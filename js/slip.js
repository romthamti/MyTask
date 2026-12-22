// ---------- อ่านสลิปโอนเงิน (OCR ในเบราว์เซอร์) ----------
// รูปถูกอ่านในเครื่องนี้เท่านั้น ไม่ได้อัปโหลดหรือบันทึกไว้ที่ไหน
// ที่โหลดจากอินเทอร์เน็ตมีแค่ตัวอ่าน (Tesseract.js) และข้อมูลภาษาไทย/อังกฤษ ครั้งแรกครั้งเดียว แล้วเบราว์เซอร์จะจำไว้
const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

let workersPromise = null;
let onProgress = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), { src, async: true });
    s.onload = resolve;
    s.onerror = () => reject(new Error('load failed'));
    document.head.append(s);
  });
}

// 2 ตัวอ่านทำงานขนานกัน: ไทย+อังกฤษ (ชื่อ เลขที่รายการ จำนวนเงิน) และไทยล้วน (วันที่)
// เพราะโหมดสองภาษามักอ่านตัวย่อเดือนเป็นอักษรอังกฤษ เช่น "ธ.ค." → "se."
function getWorkers() {
  workersPromise ??= (async () => {
    if (!window.Tesseract) await loadScript(TESSERACT);
    const main = await window.Tesseract.createWorker(['tha', 'eng'], 1, { logger: (m) => onProgress?.(m) });
    const thai = await window.Tesseract.createWorker('tha', 1);
    return [main, thai];
  })().catch((err) => {
    workersPromise = null;
    throw err;
  });
  return workersPromise;
}

// progress({ stage: 'loading' | 'reading', pct })
export async function readSlip(file, progress) {
  onProgress = (m) =>
    progress?.({
      stage: m.status === 'recognizing text' ? 'reading' : 'loading',
      pct: Math.round((m.progress || 0) * 100),
    });
  try {
    const [[main, thai], image] = await Promise.all([getWorkers(), prepare(file)]);
    const [a, b] = await Promise.all([main.recognize(image), thai.recognize(image)]);
    return parseSlip(a.data.text || '', b.data.text || '');
  } finally {
    onProgress = null;
  }
}

// ขยายรูปเล็กให้ใหญ่ขึ้น (กว้างราว 1,400px) แปลงเป็นขาวดำ และปรับความเข้มตามพื้นหลังแต่ละจุด
async function prepare(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(Math.max(1400 / bmp.width, 1), 2.5);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const g = c.getContext('2d');
    g.filter = 'grayscale(1)';
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    normalize(g, c.width, c.height);
    return c;
  } catch {
    return file;
  }
}

// ยืดความเข้มของแต่ละบริเวณให้เต็มช่วง ตัวหนังสือสีจาง (มักเป็นวันที่) หรือบนพื้นสีจึงไม่หายไปตอนอ่าน
function normalize(g, w, h) {
  const image = g.getImageData(0, 0, w, h);
  const px = image.data;
  const size = 32;
  const cols = Math.ceil(w / size);
  const rows = Math.ceil(h / size);
  const lo = new Uint8Array(cols * rows).fill(255);
  const hi = new Uint8Array(cols * rows);
  const cell = (x, y) => Math.floor(y / size) * cols + Math.floor(x / size);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = px[(y * w + x) * 4];
      const k = cell(x, y);
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  // รวมช่องข้างเคียง ไม่ให้เกิดรอยต่อระหว่างช่อง
  const min = new Uint8Array(cols * rows);
  const max = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let a = 255;
      let b = 0;
      for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) {
        for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) {
          a = Math.min(a, lo[y * cols + x]);
          b = Math.max(b, hi[y * cols + x]);
        }
      }
      min[r * cols + c] = a;
      max[r * cols + c] = b;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const k = cell(x, y);
      const range = max[k] - min[k];
      // ความต่างน้อยมาก = พื้นหลังเปล่า
      px[p] = px[p + 1] = px[p + 2] = range < 40 ? 255 : ((px[p] - min[k]) / range) * 255;
    }
  }
  g.putImageData(image, 0, 0);
}

// ---------- แยกข้อมูลจากข้อความในสลิป ----------
const TH_MONTHS = ['มค', 'กพ', 'มีค', 'เมย', 'พค', 'มิย', 'กค', 'สค', 'กย', 'ตค', 'พย', 'ธค'];
const TH_MONTHS_FULL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// ปี 2 หลัก: ≥ 50 = พ.ศ. (69 → 2569) · < 50 = ค.ศ. (26 → 2026) · ปี 4 หลักที่เกิน 2400 = พ.ศ.
function toYear(y) {
  let n = Number(y);
  if (y.length <= 2) n += n >= 50 ? 2500 : 2000;
  return n > 2400 ? n - 543 : n;
}

// ตัวย่อเดือนที่ OCR มักอ่านเพี้ยน (ตัดจุด สระล่าง และวรรณยุกต์ออกแล้ว) เช่น "ก.ุค." "ม.ด." "5.ค." "รธ.ค."
// ค ตัวท้ายมักกลายเป็น ด ต ล ๑ · ก ตัวหน้ามักกลายเป็น ค ถ ภ · ธ ตัวหน้ามักกลายเป็น ร 5
const K = '[คฅดตลศ๑]{1,2}$';
const MONTH_SHAPES = [
  [3, /^เ[มน]ย{1,2}$/],
  [5, /^[มบ]{1,2}[ิีึื]?ย{1,2}$/],
  [2, new RegExp(`^[มบ]{1,2}[ิีึื]${K}`)],
  [0, new RegExp(`^[มบ]{1,2}${K}`)],
  [1, /^[กคถภ]{1,2}[พฟ]$/],
  [8, /^[กคถภ]{1,2}ย{1,2}$/],
  [10, /^[พฟ]ย{1,2}$/],
  [4, new RegExp(`^[พฟ]${K}`)],
  [11, new RegExp(`^(?:ร?ธ|ร|5|๕)${K}`)],
  [7, new RegExp(`^ส${K}`)],
  [9, new RegExp(`^ต${K}`)],
  [6, new RegExp(`^[กคถภ]${K}`)],
];
const stripMarks = (s) => s.replace(/[ัิ-ฺ็-๎]/g, '');
function thaiMonth(word) {
  const w = word.replace(/[^ก-๙\d]/g, '');
  const exact = TH_MONTHS.indexOf(w);
  if (exact !== -1) return exact;
  const full = TH_MONTHS_FULL.findIndex((m) => stripMarks(w).startsWith(stripMarks(m)));
  if (full !== -1) return full;
  const shape = w.replace(/[ัุ-ฺ็-๎]/g, '');
  return MONTH_SHAPES.find(([, re]) => re.test(shape))?.[0] ?? -1;
}

const pad = (n) => String(n).padStart(2, '0');

function validDate(y, m, d) {
  const date = new Date(y, m, d);
  if (date.getMonth() !== m || date.getDate() !== d) return '';
  const now = Date.now();
  // ไม่รับวันในอนาคต และไม่เก่าเกิน 2 ปี
  if (date.getTime() > now + 86400000 || date.getTime() < now - 2 * 365 * 86400000) return '';
  return `${y}-${pad(m + 1)}-${pad(d)}`;
}

// ปีอ่านไม่ออก: ใช้ปีล่าสุดที่วันนั้นยังไม่เป็นอนาคต
function guessYear(m, d) {
  const y = new Date().getFullYear();
  return validDate(y, m, d) || validDate(y - 1, m, d);
}

// วันที่แบบเดือนภาษาไทย · guessed = ต้องเดาปี
function thaiDate(text) {
  let guess = null;
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[ \t]*((?:5[ \t]*\.|[ก-๙])[^\d\n]{1,14}?)[ \t]*(25[ \t]?\d{2}|20\d{2}|\d{2})/g)) {
    const month = thaiMonth(m[2]);
    if (month === -1) continue;
    const iso = validDate(toYear(m[3].replace(/\s/g, '')), month, Number(m[1]));
    if (iso) return { iso, guessed: false };
    const g = guessYear(month, Number(m[1]));
    if (g) guess ??= { iso: g, guessed: true };
  }
  return guess;
}

function otherDate(text) {
  for (const m of text.matchAll(/(\d{1,2})\s*([A-Za-z]{3,9})\.?,?\s*(\d{4}|\d{2})(?!\d)/g)) {
    const month = EN_MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (month !== -1) {
      const iso = validDate(toYear(m[3]), month, Number(m[1]));
      if (iso) return iso;
    }
  }
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g)) {
    const iso = validDate(toYear(m[3]), Number(m[2]) - 1, Number(m[1]));
    if (iso) return iso;
  }
  return '';
}

// เลขที่รายการของหลายธนาคารขึ้นต้นด้วยวันที่ (YYYYMMDD…) ซึ่งอ่านแม่นกว่าตัวย่อเดือน
// ใช้เมื่อ "วัน" ตรงกับที่อ่านจากบรรทัดวันที่เท่านั้น กันเลขอื่นที่บังเอิญคล้ายวันที่
function refDate(text, isos) {
  const days = isos.map((iso) => iso.slice(8));
  for (const line of text.split(/\n/)) {
    for (const m of line.replace(/\s/g, '').matchAll(/(?<!\d)(20\d{2}|25\d{2})(0[1-9]|1[0-2])([0-3]\d)(?=\d{4})/g)) {
      const iso = days.includes(m[3]) && validDate(toYear(m[1]), Number(m[2]) - 1, Number(m[3]));
      if (iso) return iso;
    }
  }
  return '';
}

// คืนค่า { date, dateCheck } · dateCheck = ควรให้ผู้ใช้ตรวจวันที่
const OLD_SLIP_DAYS = 45;
function findDate(text, thaiText) {
  const found = [thaiDate(thaiText), thaiDate(text)].filter(Boolean).sort((a, b) => a.guessed - b.guessed);
  const other = otherDate(text);
  const isos = [...found.map((f) => f.iso), other].filter(Boolean);
  const byRef = refDate(text, isos);
  if (byRef) return { date: byRef, dateCheck: false };
  const date = isos[0] || '';
  // สลิปมักเพิ่งโอน: วันที่เก่าผิดปกติอาจเป็นเดือนที่อ่านผิด
  const old = !!date && Date.now() - new Date(`${date}T00:00`).getTime() > OLD_SLIP_DAYS * 86400000;
  return { date, dateCheck: !date || old || !!found[0]?.guessed || new Set(found.map((f) => f.iso)).size > 1 };
}

// จำนวนเงินมีทศนิยม 2 ตำแหน่งเสมอ เช่น 1,250.00 (OCR อาจอ่านจุลภาคเป็นเว้นวรรค)
const MONEY = /(?<![\d.,])(\d{1,3}(?:[,\s]\d{3})+|\d+)[.,](\d{2})(?![\d])/g;
const toSatang = (m) => Number(m[1].replace(/[,\s]/g, '')) * 100 + Number(m[2]);
const SKIP_LINE = /ค่าธรรมเนียม|fee|คงเหลือ|balance/i;

function findAmount(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (!/จำนวน|ยอด|amount|total/i.test(lines[i]) || SKIP_LINE.test(lines[i])) continue;
    for (const line of [lines[i], lines[i + 1] || '']) {
      const m = [...line.matchAll(MONEY)][0];
      if (m && toSatang(m) > 0) return toSatang(m);
    }
  }
  // ไม่มีคำว่า "จำนวน": ใช้ยอดที่มากที่สุด (ไม่นับค่าธรรมเนียม/ยอดคงเหลือ)
  const all = lines.filter((l) => !SKIP_LINE.test(l)).flatMap((l) => [...l.matchAll(MONEY)].map(toSatang));
  return all.length ? Math.max(...all) : 0;
}

const NAME_START = /^(?:นาย|นางสาว|นาง|น\.ส\.?|ด\.ช\.|ด\.ญ\.|mr\.?|mrs\.?|ms\.?|miss|บริษัท|บจก|หจก|ร้าน|company|co\.)/i;
const COMPANY = /^(?:บริษัท|บจก|หจก|ร้าน|company|co\.)/i;
const NOT_NAME = /ธนาคาร|^ธ\.|bank|พร้อมเพย์|promptpay|เลขที่|อ้างอิง|ref|จำนวน|amount|ค่าธรรมเนียม/i;

function cleanName(s) {
  return s
    .replace(/[xX*\d-]{4,}.*$/, '') // ตัดเลขบัญชีที่ปิดบังไว้ เช่น xxx-x-x1234-x
    .replace(/[|:：]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}
const looksLikeName = (s) => s.length >= 3 && /[ก-๙A-Za-z]{2}/.test(s) && !NOT_NAME.test(s);

function findRecipient(lines) {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(?:ไปยัง|ไป|ถึง|ผู้รับเงิน|ผู้รับ|to|receiver|payee)\s*[:：]?\s*(.*)$/i);
    if (!m) continue;
    for (const cand of [m[1], lines[i + 1] || '']) {
      const name = cleanName(cand);
      if (looksLikeName(name)) return name;
    }
  }
  // ไม่มีป้ายกำกับ (เช่น สลิปกสิกร): บรรทัดแรกที่เป็นชื่อคือผู้โอน บรรทัดที่สองคือผู้รับ
  const names = lines.filter((l) => NAME_START.test(l)).map(cleanName).filter(looksLikeName);
  if (names.length >= 2) return names[1];
  if (names.length === 1 && COMPANY.test(names[0])) return names[0];
  return '';
}

function findRef(lines) {
  const label = /(?:เลขที่รายการ|รหัสอ้างอิง|หมายเลขอ้างอิง|เลขที่อ้างอิง|ref(?:erence)?\.?\s*(?:no\.?|id|code)?|transaction\s*(?:id|no\.?))\s*[:：]?\s*(.*)$/i;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(label);
    if (!m) continue;
    for (const cand of [m[1], lines[i + 1] || '']) {
      const ref = cand.replace(/\s/g, '').match(/[A-Za-z0-9]{8,}/);
      if (ref) return ref[0].slice(0, 64);
    }
  }
  // อ่านป้ายไม่ออก: ใช้รหัสยาว ๆ ที่มีตัวเลขอย่างน้อย 8 ตัว (เบอร์โทร/เลขบัญชีสั้นกว่านี้)
  for (const line of lines) {
    if (line.search(MONEY) !== -1) continue;
    const m = line.replace(/\s/g, '').match(/[A-Za-z0-9]{12,}/g)?.find((x) => (x.match(/\d/g) || []).length >= 8);
    if (m) return m.slice(0, 64);
  }
  return '';
}

// เดาหมวดจากชื่อผู้รับ/ร้านค้า
// [หมวด, คำที่พบ, ประเภท (ไม่ระบุ = รายจ่าย)]
const CATEGORY_HINTS = [
  ['invest', /กองทุน|\bfunds?\b|หุ้น|หลักทรัพย์|securities|บลจ|asset\s*management|bitkub|binance|ทองคำ|ฮั่วเซ่งเฮง/i, 'saving'],
  ['food', /ร้านอาหาร|อาหาร|กาแฟ|coffee|cafe|คาเฟ่|grab\s*food|lineman|ไลน์แมน|foodpanda|starbucks|kfc|mcdonald|แมคโดนัลด์|swensen|mk\s|ก๋วยเตี๋ยว|ข้าว/i],
  ['transport', /grab|bolt|bts|mrt|ปตท|ptt|bangchak|บางจาก|shell|เชลล์|ทางด่วน|easy\s*pass|น้ำมัน|รถไฟ|การบิน|airways|air\s?asia/i],
  ['bills', /การไฟฟ้า|ไฟฟ้า|ประปา|\bmea\b|\bpea\b|true|ทรู|\bais\b|dtac|3bb|internet|อินเทอร์เน็ต|ค่าไฟ|ค่าน้ำ|ประกัน|insurance/i],
  ['shopping', /shopee|lazada|7-?eleven|เซเว่น|lotus|โลตัส|big\s?c|บิ๊กซี|makro|แม็คโคร|central|เซ็นทรัล|uniqlo|ikea|tops/i],
  ['health', /โรงพยาบาล|hospital|clinic|คลินิก|pharmacy|ร้านยา|เภสัช|boots|watsons|ทันตกรรม|dental/i],
  ['fun', /netflix|spotify|youtube|steam|cinema|โรงภาพยนตร์|major|sf\s?cinema|คอนเสิร์ต|ticket/i],
];

// thaiRaw = ข้อความจากตัวอ่านไทยล้วน (ใช้หาวันที่)
// คืนค่า { amount (สตางค์), date (YYYY-MM-DD หรือ ''), dateCheck, name, ref, kind: 'payment'|'transfer', category, type }
export function parseSlip(raw, thaiRaw = '') {
  // OCR มักแยก "ำ" เป็น นิคหิต + สระอา
  const text = raw.replace(/ํา/g, 'ำ');
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const name = findRecipient(lines);
  const hay = name || text;
  const hint = CATEGORY_HINTS.find(([, re]) => re.test(hay));
  return {
    amount: findAmount(lines),
    ...findDate(text, thaiRaw.replace(/ํา/g, 'ำ')),
    name,
    ref: findRef(lines),
    kind: /ชำระ|payment|bill\s*pay/i.test(text) ? 'payment' : 'transfer',
    category: hint?.[0] || '',
    type: hint?.[2] || 'expense',
  };
}
