/**
 * Printouts: sale invoice, booking receipt, payment receipt/voucher, delivery note, warranty card,
 * installment schedule card, paid-in-full certificate, purchase invoice and QR stickers.
 * Every document prints on A4 paper, with English or Urdu labels.
 *
 * Printing goes through a hidden frame and the system print dialog, so it works with any printer
 * driver in the browser and in the desktop app.
 */
import QRCode from 'qrcode';
import type {
  Installment,
  Payment,
  PrintLanguage,
  PurchaseInvoice,
  Sale,
  ScooterModel,
  ScooterUnit,
  ShowroomData,
  ShowroomSettings,
  WarrantyClaim,
  WarrantyTerm,
} from '@/types/showroom';
import { CLAIM_STATUS_LABEL } from './warranty';
import { lineWarrantyTerms, periodText, termEnd, termMonths, warrantyUnitOf } from './warrantyTerms';
import { saleScooters, type SaleScooter } from './saleScooters';
import { ledgerOf, revenueDate, type Derived } from './derive';
import { addPeriods } from './installments';
import { amountInWords, dayOf, fmtDate, fmtDateTime, num, round2, rs } from './format';
import { label as L, methodLabel, modeLabel, type LabelKey } from './printLabels';
import { ACEVA_LOGO } from './acevaLogo';
import urdu400 from '@fontsource/noto-nastaliq-urdu/files/noto-nastaliq-urdu-arabic-400-normal.woff2?url';
import urdu700 from '@fontsource/noto-nastaliq-urdu/files/noto-nastaliq-urdu-arabic-700-normal.woff2?url';

export interface PrintCtx {
  data: ShowroomData;
  derived: Derived;
  settings: ShowroomSettings;
  lang?: PrintLanguage;
}

const icon = (paths: string) =>
  `<span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg></span>`;

/** The banner at the foot of every printout: ACEVA's logo, who built the system, and how to reach them. */
const DEVELOPER_BANNER = `<div class="aceva" dir="ltr">
  <img class="aceva-logo" src="${ACEVA_LOGO}" alt="ACEVA Technology">
  <div class="aceva-text">
    <div class="aceva-by">System developed by</div>
    <div class="aceva-name">ACEVA <span>Technology</span></div>
    <div class="aceva-cta">Need a system like this for your business?<br><b>Contact us today.</b></div>
  </div>
  <div class="aceva-contact">
    <div class="aceva-item">${icon('<path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>')}<b>Mondar Naka, Opposite Ali's Banquet Shadi Hall</b></div>
    <div class="aceva-item">${icon('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>')}<b>0305-5552230</b></div>
    <div class="aceva-item">${icon('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>')}<b>contact@acevatech.com</b></div>
  </div>
</div>`;

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Numbers, serials and money stay left-to-right inside Urdu text. */
const ltr = (v: unknown) => `<span class="ltr">${esc(v)}</span>`;
const money = (n: number) => ltr(rs(n));

const PAGE_CSS = `
  /*
   * No page margin, so the browser has no room to print its own header and footer (page title,
   * date, the address bar such as "localhost:8080" and page numbers). The sheet's margins come
   * from the body's side padding and from the frame's empty header and footer rows, which repeat
   * on every page.
   */
  @page { size: A4; margin: 0; }
  body.framed { padding: 0 13mm; }
  table.frame > thead td, table.frame > tfoot td { height: 12mm; padding: 0; }
  table.frame > tbody > tr > td { padding: 0; }
  :root { --brand: #1e3a8a; --brand-soft: #eef2fb; --brand-line: #c7d2ee; --ink: #111827; --text: #374151; --muted: #6b7280; --line: #e5e7eb; --zebra: #f8fafc; --ok: #15803d; --bad: #b91c1c; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: var(--ink); }
  body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 12px; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body.ur { font-family: 'Jameel Noori Nastaleeq', 'Noto Nastaliq Urdu', 'Urdu Typesetting', 'Noto Naskh Arabic', 'Segoe UI', serif; line-height: 1.9; }
  body.ur * { letter-spacing: 0 !important; }
  .ltr { direction: ltr; unicode-bidi: isolate; display: inline-block; font-family: 'Segoe UI', Arial, sans-serif; }
  h1, h2, h3, p { margin: 0; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: start; vertical-align: top; }
  .num { text-align: end; white-space: nowrap; }
  .muted { color: var(--muted); }
  .bold { font-weight: 700; }
  .center { text-align: center; }

  /* One page: the content at the top, signatures and footer at the bottom of the sheet. */
  .doc { min-height: 268mm; display: flex; flex-direction: column; }
  .doc-end { margin-top: auto; padding-top: 14px; break-inside: avoid; }

  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; padding-bottom: 14px; border-bottom: 3px solid var(--brand); }
  .brand { display: flex; gap: 14px; align-items: center; min-width: 0; }
  .brand img { width: 72px; height: 72px; object-fit: contain; flex: none; }
  .brand h1 { font-size: 25px; font-weight: 800; color: var(--brand); line-height: 1.15; }
  .brand .tag { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .brand .contact { font-size: 11.5px; color: var(--text); margin-top: 6px; line-height: 1.55; }
  .title { flex: none; text-align: end; }
  .title h2 { display: inline-block; background: var(--brand); color: #fff; font-size: 14px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; padding: 6px 14px; border-radius: 4px; }
  .meta { width: auto; margin-top: 10px; margin-inline-start: auto; font-size: 12px; }
  .meta td { padding: 2px 0; }
  .meta td.k { color: var(--muted); padding-inline-end: 14px; }
  .meta td.v { font-weight: 700; text-align: end; }

  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 16px; }
  .box { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; break-inside: avoid; }
  .grid2 + .box, .head + .box { margin-top: 16px; }
  .box h3, .section h3 { font-size: 10.5px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; color: var(--brand); margin-bottom: 6px; }
  .section h3 { padding-bottom: 4px; border-bottom: 1px solid var(--line); }
  .kv { display: grid; grid-template-columns: auto 1fr; column-gap: 12px; row-gap: 3px; }
  .kv.cols2 { grid-template-columns: auto 1fr auto 1fr; column-gap: 14px; }
  .kv .k { color: var(--muted); white-space: nowrap; }
  .kv .v { font-weight: 600; word-break: break-word; }

  table.lines { margin-top: 16px; }
  .section table.lines { margin-top: 0; }
  table.lines th { background: var(--brand); color: #fff; font-size: 10.5px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; padding: 8px 10px; }
  table.lines td { padding: 8px 10px; border-bottom: 1px solid var(--line); }
  table.lines tbody tr:nth-child(even) td { background: var(--zebra); }
  table.lines tr { break-inside: avoid; }
  table.lines .sr { width: 34px; color: var(--muted); }
  table.lines .sub { display: block; font-size: 10.5px; color: var(--muted); margin-top: 1px; }
  table.lines.compact th { padding: 6px 10px; }
  table.lines.compact td { padding: 4px 10px; }

  .summary { display: flex; gap: 24px; align-items: flex-start; margin-top: 16px; break-inside: avoid; }
  .summary .side { flex: 1; min-width: 0; }
  .summary .side > * + * { margin-top: 12px; }
  .totals { width: 310px; flex: none; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
  .totals td { padding: 6px 12px; }
  .totals tr + tr td { border-top: 1px solid var(--line); }
  .totals tr.grand td { background: var(--brand); color: #fff; font-size: 15px; font-weight: 800; }
  .totals tr.due td { background: var(--brand-soft); color: var(--brand); font-size: 14px; font-weight: 800; }
  .totals tr.due.clear td { color: var(--ok); }

  .words { background: var(--zebra); border-inline-start: 3px solid var(--brand); border-radius: 4px; padding: 8px 12px; }
  .words .k { font-size: 10.5px; font-weight: 700; letter-spacing: .8px; text-transform: uppercase; color: var(--muted); }
  .words .v { font-weight: 600; margin-top: 2px; }

  .hero { display: flex; justify-content: space-between; align-items: center; gap: 20px; margin-top: 16px; padding: 16px 20px; border: 1px solid var(--brand-line); border-radius: 10px; background: var(--brand-soft); break-inside: avoid; }
  .hero .k { font-size: 11px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; color: var(--brand); }
  .hero .words-line { margin-top: 4px; font-weight: 600; color: var(--text); }
  .hero .amount { font-size: 30px; font-weight: 800; color: var(--brand); white-space: nowrap; }
  .after { display: flex; justify-content: space-between; gap: 16px; margin-top: 16px; padding: 10px 14px; border: 1px solid var(--line); border-radius: 8px; font-size: 13px; break-inside: avoid; }
  .after b { font-size: 14px; }

  .section { margin-top: 16px; break-inside: avoid; }
  .note { margin-top: 16px; padding: 10px 12px; border-radius: 6px; background: var(--brand-soft); border-inline-start: 3px solid var(--brand); font-weight: 600; }
  .stamp { display: inline-block; border: 2.5px solid var(--bad); color: var(--bad); border-radius: 6px; padding: 3px 14px; font-size: 15px; font-weight: 800; letter-spacing: 3px; text-transform: uppercase; transform: rotate(-4deg); }
  .stamp.ok { border-color: var(--ok); color: var(--ok); }

  .terms { margin: 0; padding-inline-start: 18px; font-size: 10.5px; color: var(--text); }
  .terms li + li { margin-top: 2px; }
  .sign { display: flex; justify-content: space-between; gap: 40px; margin-top: 34px; }
  .sign > div { width: 220px; border-top: 1.5px solid var(--ink); padding-top: 6px; text-align: center; font-size: 11px; color: var(--muted); }
  .sign .who { display: block; color: var(--ink); font-weight: 600; }
  .footer { margin-top: 14px; padding-top: 8px; border-top: 1px solid var(--line); text-align: center; }
  .footer .thanks { font-size: 13px; font-weight: 600; color: var(--brand); }
  .footer .printed { margin-top: 2px; font-size: 9.5px; color: var(--muted); }

  /* Starts in the logo's own background colour (#161817), so the logo blends into the banner. */
  .aceva { display: flex; align-items: center; gap: 16px; margin-top: 10px; padding: 6px 18px 6px 6px; border-radius: 10px; background: linear-gradient(90deg, #161817 0%, #161817 22%, #1e3a8a 70%, #2563eb 100%); color: #fff; text-align: left; font-family: 'Segoe UI', Arial, sans-serif; line-height: 1.35; break-inside: avoid; }
  .aceva-logo { height: 82px; width: auto; flex: none; display: block; border-radius: 6px; }
  .aceva-text { flex: 1; min-width: 0; padding-left: 16px; border-left: 1px solid rgba(255, 255, 255, .22); }
  .aceva-by { font-size: 9px; font-weight: 600; letter-spacing: 1.5px; text-transform: uppercase; color: #bfdbfe; }
  .aceva-name { font-size: 20px; font-weight: 800; letter-spacing: .5px; color: #fff; }
  .aceva-name span { font-weight: 400; color: #bfdbfe; }
  .aceva-cta { margin-top: 2px; font-size: 9.5px; color: #dbeafe; }
  .aceva-cta b { color: #fff; }
  .aceva-contact { display: flex; flex-direction: column; gap: 5px; font-size: 11px; flex: none; }
  .aceva-item { display: flex; align-items: center; gap: 7px; white-space: nowrap; }
  .aceva-item b { font-weight: 700; color: #fff; }
  .aceva .ic { width: 20px; height: 20px; border-radius: 50%; background: rgba(255, 255, 255, .18); display: inline-flex; align-items: center; justify-content: center; flex: none; }
  .aceva .ic svg { width: 11px; height: 11px; }

  .cert { border: 4px double var(--brand); border-radius: 10px; padding: 28px 32px; margin-top: 20px; text-align: center; }
  .cert h2 { font-size: 26px; color: var(--brand); margin-bottom: 14px; letter-spacing: 1px; }
  .cert p { font-size: 14.5px; line-height: 1.8; }
  .cert .box { text-align: start; }
`;

interface PageArgs {
  title: string;
  body: string;
  lang: PrintLanguage;
  css?: string;
  /** Sheet margins from the page frame (documents). Off for sticker sheets, which set their own page. */
  framed?: boolean;
}

/**
 * The Urdu font, shipped with the app: printouts look the same without internet (it used to come
 * from Google Fonts, which an offline PC could not reach).
 */
function urduFontCss(): string {
  const at = (file: string) => (typeof document === 'undefined' ? file : new URL(file, document.baseURI).href);
  return [
    [urdu400, 400],
    [urdu700, 700],
  ]
    .map(([file, weight]) => `@font-face { font-family: 'Noto Nastaliq Urdu'; font-style: normal; font-weight: ${weight}; font-display: block; src: url('${at(String(file))}') format('woff2'); }`)
    .join(' ');
}

/** Between two documents printed together (one warranty card per scooter): the next starts on a new sheet. */
const NEXT_SHEET = '<!--next-sheet-->';

/** The full page for a printout (also used to preview printouts outside the app). */
export function documentHtml(args: PageArgs): string {
  const rtl = args.lang === 'ur';
  const framed = args.framed !== false;
  // Each document gets its own frame: a forced page break inside a table cell is not reliable.
  const body = framed
    ? args.body
        .split(NEXT_SHEET)
        .map(
          (part, i) =>
            `<table class="frame"${i ? ' style="break-before:page"' : ''}><thead><tr><td></td></tr></thead><tbody><tr><td>${part}</td></tr></tbody><tfoot><tr><td></td></tr></tfoot></table>`
        )
        .join('')
    : args.body;
  return `<!doctype html><html lang="${rtl ? 'ur' : 'en'}" dir="${rtl ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<title>${esc(args.title)}</title>
<style>${rtl ? urduFontCss() : ''}${PAGE_CSS}${args.css || ''}</style></head>
<body class="${rtl ? 'ur' : 'en'}${framed ? ' framed' : ''}">${body}</body></html>`;
}

/** Prints HTML through a hidden frame (nothing left open for the salesperson to close). */
export function printHtml(args: PageArgs) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:900px;height:1200px;border:0;';
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  if (!win) {
    frame.remove();
    return;
  }
  win.document.write(documentHtml(args));
  win.document.close();
  const cleanup = () => frame.remove();
  win.addEventListener('afterprint', cleanup);
  setTimeout(cleanup, 180000);
  const go = () => {
    win.focus();
    win.print();
  };
  // Wait for the logo and (for Urdu) the font, but never more than 2.5 s.
  const fonts = (win.document as Document & { fonts?: { ready: Promise<unknown> } }).fonts;
  const timer = setTimeout(go, 2500);
  Promise.all([
    fonts?.ready ?? Promise.resolve(),
    ...Array.from(win.document.images).map((img) => (img.complete ? Promise.resolve() : new Promise((r) => (img.onload = img.onerror = r)))),
  ]).then(() => {
    clearTimeout(timer);
    setTimeout(go, 150);
  });
}

// ------------------------------------------------------------------
// Building blocks
// ------------------------------------------------------------------

const langOf = (ctx: PrintCtx): PrintLanguage => ctx.lang || ctx.settings.printLanguage || 'en';

function header(ctx: PrintCtx, titleKey: LabelKey, meta: Array<[LabelKey, string]>) {
  const lang = langOf(ctx);
  const s = ctx.settings;
  const reach = [s.phone ? `${esc(L('phone', lang))}: ${ltr(s.phone)}` : '', s.email ? ltr(s.email) : ''].filter(Boolean).join(' &nbsp;·&nbsp; ');
  const contact = [s.address ? esc(s.address) : '', reach, s.ntn ? `NTN: ${ltr(s.ntn)}` : ''].filter(Boolean);
  return `<div class="head">
    <div class="brand">
      ${s.logo ? `<img src="${esc(s.logo)}" alt="">` : ''}
      <div>
        <h1 dir="auto">${esc(s.storeName)}</h1>
        ${s.tagline ? `<div class="tag" dir="auto">${esc(s.tagline)}</div>` : ''}
        ${contact.length ? `<div class="contact">${contact.map((c) => `<div dir="auto">${c}</div>`).join('')}</div>` : ''}
      </div>
    </div>
    <div class="title">
      <h2>${esc(L(titleKey, lang))}</h2>
      <table class="meta">${meta.map(([k, v]) => `<tr><td class="k">${esc(L(k, lang))}</td><td class="v">${v}</td></tr>`).join('')}</table>
    </div>
  </div>`;
}

function kv(rows: Array<[string, string | undefined | null]>, cls = ''): string {
  return `<div class="kv${cls ? ` ${cls}` : ''}">${rows
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `<div class="k">${esc(k)}</div><div class="v">${v}</div>`)
    .join('')}</div>`;
}

function customerBox(ctx: PrintCtx, customerId: string, extra: Array<[string, string]> = [], cls = '') {
  const lang = langOf(ctx);
  const c = ctx.derived.customerById.get(customerId);
  return `<div class="box"><h3>${esc(L('customer', lang))}</h3>${kv([
    [L('customer', lang), c ? esc(c.name) : '-'],
    [L('fatherName', lang), c?.fatherName ? esc(c.fatherName) : undefined],
    [L('cnic', lang), c?.cnic ? ltr(c.cnic) : undefined],
    [L('phone', lang), c?.phone ? ltr(c.phone) : undefined],
    [L('address', lang), c?.address ? esc(c.address) : undefined],
    ...extra,
  ], cls)}</div>`;
}

function modelSpecs(m: ScooterModel | undefined): string {
  if (!m) return '';
  const bits = [
    m.motorPowerW ? `${num(m.motorPowerW)}W` : '',
    m.batteryVoltageV && m.batteryCapacityAh ? `${m.batteryVoltageV}V ${m.batteryCapacityAh}Ah` : '',
    m.batteryChemistry || '',
    m.batteriesPerScooter > 1 ? `x${m.batteriesPerScooter}` : '',
    m.rangeKm ? `${m.rangeKm} km` : '',
    m.topSpeedKmh ? `${m.topSpeedKmh} km/h` : '',
  ].filter(Boolean);
  return bits.join(' · ');
}

function unitBox(ctx: PrintCtx, unit: ScooterUnit | undefined, modelId?: string, color?: string) {
  const lang = langOf(ctx);
  const m = ctx.derived.modelById.get(unit?.modelId || modelId || '');
  if (!unit && !m) return '';
  return `<div class="box"><h3>${esc(L('scooter', lang))}</h3>${kv([
    [L('model', lang), m ? esc(`${m.brand} ${m.name}`) : '-'],
    [L('specs', lang), m ? esc(modelSpecs(m)) : undefined],
    [L('color', lang), esc(unit?.color || color || '')],
    [L('motorNo', lang), unit ? ltr(unit.motorNo) : undefined],
    [L('chassisNo', lang), unit ? ltr(unit.chassisNo) : undefined],
    [L('batterySerial', lang), unit?.batterySerials?.length ? ltr(unit.batterySerials.join(', ')) : undefined],
    [L('controllerSerial', lang), unit?.controllerSerial ? ltr(unit.controllerSerial) : undefined],
    [L('chargerSerial', lang), unit?.chargerSerial ? ltr(unit.chargerSerial) : undefined],
    [L('keyNo', lang), unit?.keyNo ? ltr(unit.keyNo) : undefined],
    [L('year', lang), unit?.year ? ltr(unit.year) : undefined],
    [L('condition', lang), unit?.condition === 'used' ? esc(L('used', lang)) : undefined],
  ])}</div>`;
}

function wordsBox(ctx: PrintCtx, amount: number) {
  return `<div class="words"><div class="k">${esc(L('amountInWords', langOf(ctx)))}</div><div class="v">${ltr(amountInWords(amount))}</div></div>`;
}

/**
 * The bottom of every printout: terms, the two signature lines, the thank-you line and the
 * developer credit. It sits at the foot of the sheet.
 */
function closing(ctx: PrintCtx, o: { terms?: boolean; sign?: [LabelKey, LabelKey]; signedBy?: string } = {}) {
  const lang = langOf(ctx);
  const s = ctx.settings;
  const terms = o.terms
    ? (s.invoiceTerms || '')
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean)
    : [];
  const [left, right] = o.sign || ['customerSignature', 'authorizedSignature'];
  return `<div class="doc-end">
    ${terms.length ? `<div class="section"><h3>${esc(L('terms', lang))}</h3><ol class="terms">${terms.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></div>` : ''}
    <div class="sign"><div>${esc(L(left, lang))}</div><div>${o.signedBy ? `<span class="who">${esc(o.signedBy)}</span>` : ''}${esc(L(right, lang))}</div></div>
    <div class="footer">
      ${s.invoiceFooter ? `<div class="thanks" dir="auto">${esc(s.invoiceFooter)}</div>` : ''}
      <div class="printed">${esc(L('printed', lang))}: ${ltr(fmtDateTime(new Date().toISOString()))}</div>
    </div>
    ${DEVELOPER_BANNER}
  </div>`;
}

const stamp = (text: string, ok = false) => `<div><span class="stamp${ok ? ' ok' : ''}">${esc(text)}</span></div>`;

/** The scooters of a sale (one bill can hold several). */
const scootersOf = (ctx: PrintCtx, sale: Sale): SaleScooter[] => saleScooters(sale, ctx.derived);

/** "Evee C1 Air · LEVEC1N24TK000118": a scooter named in one line. */
function scooterName(s: SaleScooter): string {
  const name = s.model ? `${s.model.brand} ${s.model.name}` : s.line.description;
  return s.unit ? `${name} · ${s.unit.chassisNo}` : name;
}

/** Several scooters: one row each with its numbers. */
function scootersTable(ctx: PrintCtx, list: SaleScooter[]): string {
  const lang = langOf(ctx);
  const rows = list
    .map((s, i) => {
      const u = s.unit;
      const name = s.model ? `${s.model.brand} ${s.model.name}` : s.line.description;
      const subs = [
        s.model ? esc(modelSpecs(s.model)) : '',
        u?.batterySerials?.length ? `${esc(L('batterySerial', lang))}: ${ltr(u.batterySerials.join(', '))}` : '',
        u?.controllerSerial ? `${esc(L('controllerSerial', lang))}: ${ltr(u.controllerSerial)}` : '',
        u?.chargerSerial ? `${esc(L('chargerSerial', lang))}: ${ltr(u.chargerSerial)}` : '',
        u?.keyNo ? `${esc(L('keyNo', lang))}: ${ltr(u.keyNo)}` : '',
      ].filter(Boolean);
      return `<tr><td class="sr">${ltr(i + 1)}</td><td><span class="bold">${esc(name)}</span>${u?.condition === 'used' ? ` <span class="muted">(${esc(L('used', lang))})</span>` : ''}${subs
        .map((x) => `<span class="sub">${x}</span>`)
        .join('')}</td><td>${esc(u?.color || s.line.color || '-')}</td><td>${u ? ltr(u.chassisNo) : `<span class="muted">${esc(L('chosenAtDelivery', lang))}</span>`}</td><td>${u ? ltr(u.motorNo) : '-'}</td><td>${u?.year ? ltr(u.year) : '-'}</td></tr>`;
    })
    .join('');
  return `<div class="section"><h3>${esc(L('scooters', lang))} (${ltr(list.length)})</h3>
    <table class="lines"><thead><tr><th class="sr">#</th><th>${esc(L('model', lang))}</th><th>${esc(L('color', lang))}</th><th>${esc(L('chassisNo', lang))}</th><th>${esc(L('motorNo', lang))}</th><th>${esc(L('year', lang))}</th></tr></thead><tbody>${rows}</tbody></table>
  </div>`;
}

/**
 * The customer and the scooter at the top of a sale document. One scooter sits in a box beside the
 * customer; several get a table of their own below the customer.
 */
function partiesBlock(ctx: PrintCtx, sale: Sale, customerExtra: Array<[string, string]> = []): string {
  const list = scootersOf(ctx, sale);
  if (list.length > 1) return `<div class="grid2" style="grid-template-columns:1fr">${customerBox(ctx, sale.customerId, customerExtra, 'cols2')}</div>${scootersTable(ctx, list)}`;
  const s = list[0];
  return `<div class="grid2">${customerBox(ctx, sale.customerId, customerExtra)}${s ? unitBox(ctx, s.unit, s.line.modelId || sale.bookingModelId, s.line.color || sale.bookingColor) : ''}</div>`;
}

function salePayments(ctx: PrintCtx, saleId: string): Payment[] {
  return (ctx.derived.paymentsBySale.get(saleId) || []).filter((p) => p.direction === 'in' && p.partyType === 'customer');
}

// ------------------------------------------------------------------
// Documents
// ------------------------------------------------------------------

/** "2 years", "18 months" or "12 + 3 months" in the print language, following the admin's unit. */
function warrantyPeriod(ctx: PrintCtx, w: WarrantyTerm): string {
  const lang = langOf(ctx);
  return periodText(w, warrantyUnitOf(ctx.settings), { month: L('month', lang), months: L('months', lang), year: L('oneYear', lang), years: L('years', lang) });
}

/** The warranty one scooter of a sale was sold with (its own copy, or the model's for old sales). */
const scooterTerms = (ctx: PrintCtx, sale: Sale, s: SaleScooter) =>
  lineWarrantyTerms(s.line, ctx.derived.modelById, s.unit?.modelId || s.line.modelId || sale.bookingModelId);

/**
 * The warranty on the invoice: each part, how long, and until when (from delivery). Scooters sold
 * with the same terms share one table; different terms get a table each, headed by the scooters.
 */
function warrantySection(ctx: PrintCtx, sale: Sale): string {
  const lang = langOf(ctx);
  const list = scootersOf(ctx, sale);
  const groups: Array<{ key: string; terms: WarrantyTerm[]; scooters: SaleScooter[] }> = [];
  for (const s of list) {
    const terms = scooterTerms(ctx, sale, s).filter((w) => termMonths(w) > 0);
    if (!terms.length) continue;
    const key = JSON.stringify(terms);
    const g = groups.find((x) => x.key === key);
    if (g) g.scooters.push(s);
    else groups.push({ key, terms, scooters: [s] });
  }
  if (!groups.length) return '';
  const delivered = sale.status !== 'booked' && sale.status !== 'cancelled';
  const start = delivered ? dayOf(sale.deliveredAt || sale.date) : '';
  const head = `<thead><tr><th>${esc(L('part', lang))}</th><th>${esc(L('warranty', lang))}</th><th>${esc(L('kmLimit', lang))}</th><th>${esc(L('endDate', lang))}</th></tr></thead>`;
  const tables = groups
    .map((g) => {
      const rows = g.terms
        .map((w) => {
          const end = start ? termEnd(start, w) : '';
          return `<tr><td class="bold">${esc(w.part)}</td><td>${esc(warrantyPeriod(ctx, w))}</td><td>${w.km ? ltr(`${num(w.km)} km`) : '-'}</td><td>${end ? ltr(fmtDate(end)) : '-'}</td></tr>`;
        })
        .join('');
      // With several scooters, say which ones each table is for (all of them when they share one).
      const who = list.length > 1 && groups.length > 1 ? `<div class="bold" style="margin:8px 0 4px">${g.scooters.map((s) => esc(scooterName(s))).join(', ')}</div>` : '';
      return `${who}<table class="lines">${head}<tbody>${rows}</tbody></table>`;
    })
    .join('');
  return `<div class="section"><h3>${esc(L('warranty', lang))}</h3>
    ${tables}
    ${delivered ? '' : `<div class="muted">${esc(L('warrantyStartsOnDelivery', lang))}</div>`}
  </div>`;
}

export function saleInvoiceHtml(ctx: PrintCtx, sale: Sale): string {
  const lang = langOf(ctx);
  const d = ctx.derived;
  const fin = d.saleFin.get(sale.id);
  const isBooking = sale.status === 'booked';
  const scooterCount = scootersOf(ctx, sale).length;

  const rows = sale.lines
    .map((l, i) => {
      const name =
        l.kind === 'free'
          ? `${esc(l.description.replace(/ \(free\)$/, ''))} <span class="muted">(${esc(L('free', lang))})</span>`
          : l.kind === 'charge' && l.chargeType === 'registration'
            ? esc(L('registration', lang))
            : l.kind === 'charge' && l.chargeType === 'plate'
              ? esc(L('plate', lang))
              : esc(l.description);
      // Several scooters: each price line names its chassis, so it matches the table above.
      const chassis = scooterCount > 1 && l.kind === 'unit' && l.unitId ? d.unitById.get(l.unitId)?.chassisNo : undefined;
      const sub = chassis ? `<span class="sub">${esc(L('chassisNo', lang))}: ${ltr(chassis)}</span>` : '';
      return `<tr><td class="sr">${ltr(i + 1)}</td><td>${name}${sub}</td><td class="num">${ltr(l.qty)}</td><td class="num">${l.kind === 'free' ? '-' : money(l.price)}</td><td class="num">${l.kind === 'free' ? esc(L('free', lang)) : money(l.price * l.qty - (l.discount || 0))}</td></tr>`;
    })
    .join('');

  const tradeIn = sale.tradeInId ? ctx.data.trade_ins.find((t) => t.id === sale.tradeInId) : undefined;
  const pays = salePayments(ctx, sale.id).filter((p) => !p.reversalOfId && !d.reversedIds.has(p.id));
  const credit = pays.filter((p) => p.kind === 'credit_applied').reduce((t, p) => t + p.amount, 0);
  const cashPaid = pays
    .filter((p) => p.kind !== 'trade_in' && p.kind !== 'credit_applied')
    .reduce((t, p) => t + (p.allocations || []).filter((a) => a.saleId === sale.id).reduce((x, a) => x + a.amount, 0), 0);
  const subtotalAll = sale.subtotal + sale.chargesTotal;
  const balance = fin?.balance ?? 0;

  const totalRows: string[] = [`<tr><td>${esc(L('subtotal', lang))}</td><td class="num">${money(subtotalAll)}</td></tr>`];
  if (sale.discount) totalRows.push(`<tr><td>${esc(L('discount', lang))}</td><td class="num">- ${money(sale.discount)}</td></tr>`);
  if (sale.markupAmount) totalRows.push(`<tr><td>${esc(L('markup', lang))} (${ltr(`${sale.plan?.markupPct || 0}%`)})</td><td class="num">${money(sale.markupAmount)}</td></tr>`);
  totalRows.push(`<tr class="grand"><td>${esc(L('total', lang))}</td><td class="num">${money(sale.total)}</td></tr>`);
  if (tradeIn) totalRows.push(`<tr><td>${esc(L('tradeIn', lang))}</td><td class="num">- ${money(tradeIn.agreedValue)}</td></tr>`);
  if (credit) totalRows.push(`<tr><td>${esc(L('creditUsed', lang))}</td><td class="num">- ${money(credit)}</td></tr>`);
  totalRows.push(`<tr><td>${esc(L('paid', lang))}</td><td class="num">${money(cashPaid)}</td></tr>`);
  if (fin?.lateFees) totalRows.push(`<tr><td>${esc(L('lateFee', lang))}</td><td class="num">${money(fin.lateFees)}</td></tr>`);
  totalRows.push(`<tr class="due${balance <= 0 ? ' clear' : ''}"><td>${esc(L('balance', lang))}</td><td class="num">${money(balance)}</td></tr>`);

  const plan = sale.plan;
  const planHtml = plan
    ? `<div class="box"><h3>${esc(L('installmentSale', lang))}</h3>${kv([
        [L('downPayment', lang), money(plan.downPayment)],
        [L('installments', lang), `${ltr(plan.count)} × ${money(plan.installmentAmount)} (${esc(L(plan.frequency, lang))})`],
        [L('dueDate', lang), `${ltr(fmtDate(plan.firstDueDate))} – ${ltr(fmtDate(addPeriods(plan.firstDueDate, plan.count - 1, plan.frequency)))}`],
        [L('guarantor', lang), plan.guarantor ? esc(`${plan.guarantor.name}${plan.guarantor.cnic ? ` (${plan.guarantor.cnic})` : ''}`) : undefined],
      ])}</div>`
    : '';
  const promised = sale.promisedDate && balance > 0 ? `<div>${kv([[L('promisedDate', lang), ltr(fmtDate(sale.promisedDate))]])}</div>` : '';
  const stamps =
    sale.status === 'returned'
      ? stamp('Returned')
      : sale.status === 'cancelled'
        ? stamp('Cancelled')
        : !isBooking && fin?.status === 'paid'
          ? stamp(L('paidStatus', lang), true)
          : '';

  return `<div class="doc">
    ${header(ctx, isBooking ? 'bookingReceipt' : 'saleInvoice', [
      ['invoiceNo', ltr(sale.number)],
      ['date', ltr(fmtDate(isBooking ? sale.date : revenueDate(sale)))],
      ['paymentMode', esc(modeLabel(sale.paymentMode, lang))],
    ])}
    ${partiesBlock(ctx, sale, [[L('salesperson', lang), esc(sale.salespersonName)]])}
    <table class="lines"><thead><tr><th class="sr">#</th><th>${esc(L('item', lang))}</th><th class="num">${esc(L('qty', lang))}</th><th class="num">${esc(L('price', lang))}</th><th class="num">${esc(L('amount', lang))}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="summary">
      <div class="side">
        ${wordsBox(ctx, sale.total)}
        ${planHtml}
        ${promised}
        ${stamps}
      </div>
      <div class="totals"><table>${totalRows.join('')}</table></div>
    </div>
    ${tradeIn ? `<div class="section"><h3>${esc(L('tradeIn', lang))}</h3>${kv([
      [L('model', lang), esc(modelLabel(ctx, tradeIn.modelId))],
      [L('motorNo', lang), ltr(tradeIn.motorNo)],
      [L('chassisNo', lang), ltr(tradeIn.chassisNo)],
      [L('color', lang), esc(tradeIn.color)],
      [L('amount', lang), money(tradeIn.agreedValue)],
    ], 'cols2')}</div>` : ''}
    ${warrantySection(ctx, sale)}
    ${isBooking ? `<div class="note">${esc(L(scooterCount > 1 ? 'bookingNoteMany' : 'bookingNote', lang))}</div>` : ''}
    ${closing(ctx, { terms: true })}
  </div>`;
}

function modelLabel(ctx: PrintCtx, modelId: string | undefined) {
  const m = modelId ? ctx.derived.modelById.get(modelId) : undefined;
  return m ? `${m.brand} ${m.name}` : '-';
}

/** When each of a customer's receipts was reversed (receipt id -> reversal date). */
function reversalDates(d: Derived, customerId: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of d.paymentsByParty.get(customerId) || []) {
    if (!r.reversalOfId) continue;
    const was = out.get(r.reversalOfId);
    if (!was || r.date < was) out.set(r.reversalOfId, r.date);
  }
  return out;
}

/** Money put on a sale or booking by receipts up to `at` (receipts reversed by then do not count). */
function allocatedBy(d: Derived, saleId: string, at: string, reversed: Map<string, string>): number {
  let total = 0;
  for (const r of d.paymentsBySale.get(saleId) || []) {
    if (r.reversalOfId || r.date > at) continue;
    const rev = reversed.get(r.id);
    if (rev && rev <= at) continue;
    for (const a of r.allocations || []) if (a.saleId === saleId) total += a.amount;
  }
  return round2(total);
}

/**
 * What the customer owed (positive) or had as free credit (negative) right after a receipt. The
 * ledger counts a booking advance as money paid; it is held for the booking, so the advance on
 * bookings that were still open at that moment is added back (it is not credit).
 */
function balanceAfter(ctx: PrintCtx, p: Payment): number | undefined {
  if (p.partyType !== 'customer') return undefined;
  const d = ctx.derived;
  const entries = ledgerOf(d, 'customer', p.partyId);
  let bal = 0;
  let found: number | undefined;
  for (const e of entries) {
    bal += e.debit - e.credit;
    if (e.sourceId === p.id) found = bal;
  }
  if (found === undefined) return round2(bal + (d.bookingAdvance.get(p.partyId) || 0));
  const reversed = reversalDates(d, p.partyId);
  let advance = 0;
  for (const s of d.salesByCustomer.get(p.partyId) || []) {
    const wasBooking = s.status === 'booked' || !!s.deliveredAt || !!s.cancelInfo;
    if (!wasBooking || s.date > p.date) continue;
    if ((s.deliveredAt && s.deliveredAt <= p.date) || (s.cancelInfo && s.cancelInfo.date <= p.date)) continue;
    advance += allocatedBy(d, s.id, p.date, reversed);
  }
  return round2(found + advance);
}

/** The one sale or booking a receipt was for, and what was still to pay on it right after. */
function saleLeftAfter(ctx: PrintCtx, p: Payment): { number: string; left: number } | undefined {
  if (p.partyType !== 'customer' || p.direction !== 'in' || p.reversalOfId) return undefined;
  const ids = new Set([p.saleId, ...(p.allocations || []).map((a) => a.saleId)].filter((x): x is string => !!x));
  if (ids.size !== 1) return undefined;
  const d = ctx.derived;
  const sale = d.saleById.get([...ids][0]);
  if (!sale || sale.status === 'returned' || sale.status === 'cancelled') return undefined;
  const fin = d.saleFin.get(sale.id);
  const left = round2((fin?.total ?? sale.total) + (fin?.lateFees || 0) - allocatedBy(d, sale.id, p.date, reversalDates(d, p.partyId)));
  return { number: sale.number, left: Math.max(0, left) };
}

export function receiptHtml(ctx: PrintCtx, p: Payment): string {
  const lang = langOf(ctx);
  const d = ctx.derived;
  const isOut = p.direction === 'out';
  const party = p.partyType === 'customer' ? d.customerById.get(p.partyId) : d.supplierById.get(p.partyId);
  const reversed = d.reversedIds.has(p.id);
  const original = p.reversalOfId ? d.paymentById.get(p.reversalOfId) : undefined;

  const methods = p.splits.length
    ? p.splits
        .map((s) => {
          const acc = d.accountById.get(s.accountId);
          const detail = [acc ? esc(acc.name) : '', s.reference ? `${esc(L('reference', lang))} ${ltr(s.reference)}` : ''].filter(Boolean).join(' · ');
          return `<tr><td>${esc(methodLabel(s.method, lang))}</td><td>${detail || '-'}</td><td class="num">${money(s.amount)}</td></tr>`;
        })
        .join('')
    : `<tr><td>${esc(methodLabel(p.kind === 'trade_in' ? 'trade_in' : 'credit', lang))}</td><td>-</td><td class="num">${money(p.amount)}</td></tr>`;

  const applied = (p.allocations || [])
    .map((a) => {
      const s = d.saleById.get(a.saleId);
      const inst = a.installmentId ? ctx.derived.installmentById.get(a.installmentId) : undefined;
      const what = inst ? `${esc(L('installmentNo', lang))} ${ltr(inst.seq)} · ${esc(L('dueDate', lang))} ${ltr(fmtDate(inst.dueDate))}` : '-';
      return `<tr><td>${ltr(s?.number || '')}</td><td>${what}</td><td class="num">${money(a.amount)}</td></tr>`;
    })
    .join('');
  const bal = balanceAfter(ctx, p);
  const onSale = saleLeftAfter(ctx, p);
  const cnic = (party as { cnic?: string } | undefined)?.cnic;

  return `<div class="doc">
    ${header(ctx, isOut ? 'paymentVoucher' : 'paymentReceipt', [
      ['receiptNo', ltr(p.receiptNo)],
      ['date', ltr(fmtDateTime(p.date))],
    ])}
    ${original ? `<div class="section center">${stamp(`${L('reversalOf', lang)} ${original.receiptNo}`)}</div>` : ''}
    ${reversed ? `<div class="section center">${stamp(L('reversed', lang))}</div>` : ''}
    <div class="box"><h3>${esc(L(isOut ? 'paidTo' : 'receivedFrom', lang))}</h3>${kv([
      [p.partyType === 'customer' ? L('customer', lang) : L('supplier', lang), esc(party?.name || '-')],
      [L('phone', lang), party?.phone ? ltr(party.phone) : undefined],
      [L('cnic', lang), cnic ? ltr(cnic) : undefined],
      [L('address', lang), party?.address ? esc(party.address) : undefined],
    ], 'cols2')}</div>
    <div class="hero">
      <div>
        <div class="k">${esc(L(isOut ? 'paidOut' : 'received', lang))}</div>
        <div class="words-line">${ltr(amountInWords(p.amount))}</div>
      </div>
      <div class="amount">${money(p.amount)}</div>
    </div>
    <div class="section"><h3>${esc(L('method', lang))}</h3><table class="lines"><thead><tr><th>${esc(L('method', lang))}</th><th>${esc(L('details', lang))}</th><th class="num">${esc(L('amount', lang))}</th></tr></thead><tbody>${methods}</tbody></table></div>
    ${applied ? `<div class="section"><h3>${esc(L('appliedTo', lang))}</h3><table class="lines"><thead><tr><th>${esc(L('invoiceNo', lang))}</th><th>${esc(L('details', lang))}</th><th class="num">${esc(L('amount', lang))}</th></tr></thead><tbody>${applied}</tbody></table></div>` : ''}
    ${onSale ? `<div class="after"><span>${esc(L('stillToPayOn', lang))} ${ltr(onSale.number)}</span><b>${money(onSale.left)}</b></div>` : ''}
    ${bal !== undefined ? `<div class="after"><span>${esc(bal < -0.5 ? L('creditAfter', lang) : L('balanceAfter', lang))}</span><b>${money(bal < -0.5 ? -bal : Math.max(0, bal))}</b></div>` : ''}
    ${p.note ? `<div class="note">${esc(p.note)}</div>` : ''}
    ${closing(ctx, { sign: isOut ? ['receiverSignature', 'paidBy'] : ['customerSignature', 'receivedBy'], signedBy: p.userName })}
  </div>`;
}

export function deliveryNoteHtml(ctx: PrintCtx, sale: Sale): string {
  const lang = langOf(ctx);
  const many = scootersOf(ctx, sale).length > 1;
  const items = sale.lines
    .filter((l) => l.kind === 'part' || l.kind === 'free' || l.kind === 'unit')
    .map((l, i) => {
      const chassis = many && l.kind === 'unit' && l.unitId ? ctx.derived.unitById.get(l.unitId)?.chassisNo : undefined;
      const sub = chassis ? `<span class="sub">${esc(L('chassisNo', lang))}: ${ltr(chassis)}</span>` : '';
      return `<tr><td class="sr">${ltr(i + 1)}</td><td>${esc(l.description)}${sub}</td><td class="num">${ltr(l.qty)}</td></tr>`;
    })
    .join('');
  return `<div class="doc">
    ${header(ctx, 'deliveryNote', [
      ['invoiceNo', ltr(sale.number)],
      ['deliveredOn', ltr(fmtDate(sale.deliveredAt || sale.date))],
    ])}
    ${partiesBlock(ctx, sale)}
    <div class="section"><h3>${esc(L('itemsDelivered', lang))}</h3>
      <table class="lines"><thead><tr><th class="sr">#</th><th>${esc(L('item', lang))}</th><th class="num">${esc(L('qty', lang))}</th></tr></thead><tbody>${items}</tbody></table>
    </div>
    <div class="note">${esc(L(many ? 'deliveryConfirmMany' : 'deliveryConfirm', lang))}</div>
    ${closing(ctx)}
  </div>`;
}

/** One warranty card per scooter, each on its own sheet (the customer keeps one with each scooter). */
export function warrantyCardHtml(ctx: PrintCtx, sale: Sale): string {
  const lang = langOf(ctx);
  const start = dayOf(sale.deliveredAt || sale.date);
  const list = scootersOf(ctx, sale);
  const card = (s: SaleScooter | undefined) => {
    const terms = s ? scooterTerms(ctx, sale, s) : [];
    const rows = terms
      .map((w) => {
        const end = termEnd(start, w);
        const period = esc(warrantyPeriod(ctx, w));
        return `<tr><td class="bold">${esc(w.part)}</td><td>${period}</td><td>${w.km ? ltr(`${num(w.km)} km`) : '-'}</td><td>${ltr(fmtDate(start))}</td><td>${end ? ltr(fmtDate(end)) : '-'}</td></tr>`;
      })
      .join('');
    return `<div class="doc">
    ${header(ctx, 'warrantyCard', [
      ['invoiceNo', ltr(sale.number)],
      ['startDate', ltr(fmtDate(start))],
    ])}
    <div class="grid2">${customerBox(ctx, sale.customerId)}${s ? unitBox(ctx, s.unit, s.line.modelId) : ''}</div>
    <table class="lines"><thead><tr><th>${esc(L('part', lang))}</th><th>${esc(L('warranty', lang))}</th><th>${esc(L('kmLimit', lang))}</th><th>${esc(L('startDate', lang))}</th><th>${esc(L('endDate', lang))}</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="5" class="muted">-</td></tr>`}</tbody></table>
    ${closing(ctx, { terms: true })}
  </div>`;
  };
  return (list.length ? list : [undefined]).map(card).join(NEXT_SHEET);
}

export function warrantyClaimHtml(ctx: PrintCtx, claim: WarrantyClaim): string {
  const lang = langOf(ctx);
  const unit = claim.unitId ? ctx.derived.unitById.get(claim.unitId) : undefined;
  const sale = ctx.derived.saleById.get(claim.saleId);
  const outcome = claim.status === 'rejected' ? 'Rejected' : claim.resolution === 'replaced' ? 'Replaced' : claim.resolution === 'repaired' ? 'Repaired' : '';
  return `<div class="doc">
    ${header(ctx, 'warrantyClaim', [
      ['claimNo', ltr(claim.number)],
      ['date', ltr(fmtDate(claim.date))],
    ])}
    <div class="grid2">${customerBox(ctx, claim.customerId)}${unitBox(ctx, unit)}</div>
    <div class="box">${kv([
      [L('claimPart', lang), esc(claim.part)],
      [L('qty', lang), claim.partId && claim.qty ? ltr(claim.qty) : undefined],
      [L('claimIssue', lang), esc(claim.issue)],
      [L('claimOdometer', lang), claim.odometerKm !== undefined ? ltr(num(claim.odometerKm)) : undefined],
      [L('invoiceNo', lang), sale ? ltr(sale.number) : undefined],
      [L('claimCoverage', lang), esc(claim.coverageNote || '')],
      [L('claimResolution', lang), outcome ? esc(outcome) : undefined],
      [L('claimStatus', lang), esc(CLAIM_STATUS_LABEL[claim.status])],
    ])}</div>
    <div class="note">${esc(L('claimReceivedConfirm', lang))}</div>
    ${closing(ctx)}
  </div>`;
}

export function printWarrantyClaim(ctx: PrintCtx, claim: WarrantyClaim) {
  printHtml({ title: claim.number, body: warrantyClaimHtml(ctx, claim), lang: langOf(ctx) });
}

export function scheduleCardHtml(ctx: PrintCtx, sale: Sale): string {
  const lang = langOf(ctx);
  const d = ctx.derived;
  const plan = sale.plan;
  const fin = d.saleFin.get(sale.id);
  const insts: Installment[] = d.installmentsBySale.get(sale.id) || [];
  const rows = insts
    .map((i) => {
      const f = d.instFin.get(i.id);
      const state = !f
        ? ''
        : f.state === 'paid'
          ? L('paidStatus', lang)
          : f.isPartial
            ? L('partPaid', lang)
            : f.state === 'overdue'
              ? L('overdue', lang)
              : L('pending', lang);
      return `<tr><td>${ltr(i.seq)}</td><td>${ltr(fmtDate(i.dueDate))}</td><td class="num">${money(i.amount)}</td><td class="num">${i.lateFee ? money(i.lateFee) : '-'}</td><td class="num">${money(f?.paid || 0)}</td><td class="num">${money(f?.remaining || 0)}</td><td>${esc(state)}</td><td style="width:18%"></td></tr>`;
    })
    .join('');
  const g = plan?.guarantor;
  const planBox = plan
    ? `<div class="box"><h3>${esc(L('installmentSale', lang))}</h3>${kv([
        [L('total', lang), money(sale.total)],
        [L('downPayment', lang), money(plan.downPayment)],
        [L('installments', lang), `${ltr(plan.count)} × ${money(plan.installmentAmount)} (${esc(L(plan.frequency, lang))})`],
        [L('markup', lang), plan.markupPct ? `${ltr(`${plan.markupPct}%`)} = ${money(plan.markupAmount)}` : undefined],
        [L('lateFee', lang), plan.lateFeeEnabled ? (plan.lateFeeType === 'percent' ? ltr(`${plan.lateFeeValue}%`) : money(plan.lateFeeValue)) : undefined],
        [L('balance', lang), `<span class="bold">${money(fin?.balance || 0)}</span>`],
      ], g ? '' : 'cols2')}</div>`
    : '';
  const guarantorBox = g
    ? `<div class="box"><h3>${esc(L('guarantor', lang))}</h3>${kv([
        [L('guarantor', lang), esc(g.name)],
        [L('cnic', lang), g.cnic ? ltr(g.cnic) : undefined],
        [L('phone', lang), g.phone ? ltr(g.phone) : undefined],
        [L('relation', lang), g.relation ? esc(g.relation) : undefined],
        [L('address', lang), g.address ? esc(g.address) : undefined],
        [L('cheques', lang), plan?.chequeNumbers?.length ? ltr(plan.chequeNumbers.join(', ')) : undefined],
      ])}</div>`
    : '';
  return `<div class="doc">
    ${header(ctx, 'scheduleCard', [
      ['invoiceNo', ltr(sale.number)],
      ['date', ltr(fmtDate(revenueDate(sale)))],
    ])}
    ${partiesBlock(ctx, sale)}
    ${guarantorBox ? `<div class="grid2">${planBox}${guarantorBox}</div>` : planBox}
    <table class="lines compact"><thead><tr><th>${esc(L('installmentNo', lang))}</th><th>${esc(L('dueDate', lang))}</th><th class="num">${esc(L('amount', lang))}</th><th class="num">${esc(L('lateFee', lang))}</th><th class="num">${esc(L('paid', lang))}</th><th class="num">${esc(L('remaining', lang))}</th><th>${esc(L('status', lang))}</th><th>${esc(L('signature', lang))}</th></tr></thead>
    <tbody>${rows}</tbody></table>
    ${closing(ctx)}
  </div>`;
}

export function paidCertificateHtml(ctx: PrintCtx, sale: Sale): string {
  const lang = langOf(ctx);
  const c = ctx.derived.customerById.get(sale.customerId);
  const list = scootersOf(ctx, sale);
  const pays = salePayments(ctx, sale.id).filter((p) => !p.reversalOfId && !ctx.derived.reversedIds.has(p.id));
  const last = pays[pays.length - 1];
  const text = esc(L(list.length > 1 ? 'certificateTextMany' : 'certificateText', lang)).replace('{name}', `<b>${esc(c?.name || '')}</b>`);
  return `<div class="doc">
    ${header(ctx, 'certificate', [['invoiceNo', ltr(sale.number)]])}
    <div class="cert">
      <h2>${esc(L('certificate', lang))}</h2>
      <p>${text}</p>
      <div style="margin-top:16px">${list.length > 1 ? scootersTable(ctx, list) : unitBox(ctx, list[0]?.unit, list[0]?.line.modelId)}</div>
      <p style="margin-top:14px">${esc(L('total', lang))}: <b>${money(sale.total)}</b> &nbsp; | &nbsp; ${esc(L('closedOn', lang))}: <b>${ltr(fmtDate(last?.date || sale.updatedAt))}</b></p>
      <div style="margin-top:14px">${stamp(L('paidStatus', lang), true)}</div>
    </div>
    ${closing(ctx)}
  </div>`;
}

export function purchaseInvoiceHtml(ctx: PrintCtx, inv: PurchaseInvoice): string {
  const lang = langOf(ctx);
  const d = ctx.derived;
  const sup = d.supplierById.get(inv.supplierId);
  const rows = inv.lines
    .map((l, i) => {
      const units = (l.unitIds || []).map((id) => d.unitById.get(id) || ctx.data.units.find((u) => u.id === id)).filter(Boolean) as ScooterUnit[];
      const unitRows = units.map((u) => `<span class="sub">${ltr(`${u.chassisNo} / ${u.motorNo}`)} · ${esc(u.color)} · ${ltr(u.batterySerials.join(', '))}</span>`).join('');
      return `<tr><td class="sr">${ltr(i + 1)}</td><td>${esc(l.description)}${unitRows}</td><td class="num">${ltr(l.qty)}</td><td class="num">${money(l.unitCost)}</td><td class="num">${money(l.qty * l.unitCost)}</td></tr>`;
    })
    .join('');
  return `<div class="doc">
    ${header(ctx, 'purchaseInvoice', [
      ['invoiceNo', ltr(inv.number)],
      ['date', ltr(fmtDate(inv.date))],
      ['supplierInvoice', ltr(inv.supplierInvoiceNo || '-')],
    ])}
    <div class="box"><h3>${esc(L('supplier', lang))}</h3>${kv([
      [L('supplier', lang), esc(sup?.name || '-')],
      [L('phone', lang), sup?.phone ? ltr(sup.phone) : undefined],
      [L('address', lang), sup?.address ? esc(sup.address) : undefined],
    ], 'cols2')}</div>
    <table class="lines"><thead><tr><th class="sr">#</th><th>${esc(L('item', lang))}</th><th class="num">${esc(L('qty', lang))}</th><th class="num">${esc(L('unitCost', lang))}</th><th class="num">${esc(L('amount', lang))}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="summary">
      <div class="side">
        ${wordsBox(ctx, inv.total)}
        ${inv.status === 'cancelled' ? stamp('Cancelled') : ''}
      </div>
      <div class="totals"><table>
        <tr><td>${esc(L('subtotal', lang))}</td><td class="num">${money(inv.subtotal)}</td></tr>
        ${inv.extraCostTotal ? `<tr><td>${esc(L('extraCosts', lang))} (${esc(inv.extraCosts.map((x) => x.label).join(', '))})</td><td class="num">${money(inv.extraCostTotal)}</td></tr>` : ''}
        <tr class="grand"><td>${esc(L('total', lang))}</td><td class="num">${money(inv.total)}</td></tr>
      </table></div>
    </div>
    ${closing(ctx, { sign: ['preparedBy', 'authorizedSignature'] })}
  </div>`;
}

// ------------------------------------------------------------------
// Print entry points
// ------------------------------------------------------------------

export type SaleDoc = 'invoice' | 'delivery' | 'warranty' | 'schedule' | 'certificate';

export function saleDocHtml(ctx: PrintCtx, sale: Sale, doc: SaleDoc): string {
  return doc === 'invoice'
    ? saleInvoiceHtml(ctx, sale)
    : doc === 'delivery'
      ? deliveryNoteHtml(ctx, sale)
      : doc === 'warranty'
        ? warrantyCardHtml(ctx, sale)
        : doc === 'schedule'
          ? scheduleCardHtml(ctx, sale)
          : paidCertificateHtml(ctx, sale);
}

export function printSaleDoc(ctx: PrintCtx, sale: Sale, doc: SaleDoc) {
  printHtml({ title: `${sale.number} ${doc}`, body: saleDocHtml(ctx, sale, doc), lang: langOf(ctx) });
}

export function printReceipt(ctx: PrintCtx, p: Payment) {
  printHtml({ title: p.receiptNo, body: receiptHtml(ctx, p), lang: langOf(ctx) });
}

export function printPurchaseInvoice(ctx: PrintCtx, inv: PurchaseInvoice) {
  printHtml({ title: inv.number, body: purchaseInvoiceHtml(ctx, inv), lang: langOf(ctx) });
}

export type StickerLayout = 'a4-sheet' | 'label-50x30';

/** QR sticker per scooter: the QR holds the chassis number, so scanning it at sale finds the scooter. */
export async function printQrStickers(ctx: PrintCtx, units: ScooterUnit[], layout: StickerLayout) {
  const stickers = await Promise.all(
    units.map(async (u) => {
      const svg = await QRCode.toString(u.chassisNo, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
      const m = ctx.derived.modelById.get(u.modelId);
      return `<div class="sticker">
        <div class="qr">${svg}</div>
        <div class="info">
          <div class="store">${esc(ctx.settings.storeName)}</div>
          <div class="model">${esc(m ? `${m.brand} ${m.name}` : '')}</div>
          <div class="row"><span>CH:</span> <b>${esc(u.chassisNo)}</b></div>
          <div class="row"><span>MT:</span> ${esc(u.motorNo)}</div>
          <div class="row">${esc(u.color)} · ${esc(u.year)}${u.condition === 'used' ? ' · USED' : ''}</div>
        </div>
      </div>`;
    })
  );
  const css =
    layout === 'a4-sheet'
      ? `@page { size: A4; margin: 8mm; }
         body { font-family: 'Segoe UI', Arial, sans-serif; }
         .sheet { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm; }
         .sticker { border: 1px dashed #999; height: 33mm; padding: 2mm; display: flex; gap: 2mm; align-items: center; page-break-inside: avoid; overflow: hidden; }`
      : `@page { size: 50mm 30mm; margin: 0; }
         body { font-family: 'Segoe UI', Arial, sans-serif; }
         .sheet { display: block; }
         .sticker { width: 50mm; height: 30mm; padding: 1.5mm; display: flex; gap: 1.5mm; align-items: center; page-break-after: always; overflow: hidden; }`;
  const shared = `
    .qr { width: 24mm; height: 24mm; flex: none; }
    .qr svg { width: 100%; height: 100%; }
    .info { font-size: 7.5pt; line-height: 1.25; min-width: 0; }
    .info .store { font-weight: 800; font-size: 7pt; text-transform: uppercase; }
    .info .model { font-weight: 700; }
    .info .row { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .info b { font-size: 8pt; }`;
  printHtml({
    title: 'QR stickers',
    body: `<div class="sheet">${stickers.join('')}</div>`,
    lang: 'en',
    css: `${css}${shared}`,
    framed: false,
  });
}
