// Схемы зала для сайта и журнала броней. Нарисованы по наброскам ресторана (декабрь 2026).
// Сетка 600×800: вход снизу, бар справа внизу, окна в парк — правая стена.
// Стол: [номер, x, y, ширина, высота, форма, мест, у окна]. Форма: s — прямоугольный, r — круглый, o — овальный.
// deco: колонны (col), стейшн (station), бар (bar).
window.HALLS = {
  // будни (вс–чт)
  main: {
   w: 600, h: 800,
   tables: [
    ["31", 24, 62, 84, 58, "s", 5, 0],
    ["32", 184, 69, 72, 52, "s", 4, 0],
    ["40", 377, 60, 58, 58, "r", 3, 0],
    ["41", 488, 51, 84, 58, "s", 5, 1],
    ["30", 32, 198, 84, 58, "s", 6, 0],
    ["33", 200, 195, 72, 52, "s", 4, 0],
    ["43", 370, 220, 58, 58, "r", 3, 0],
    ["42", 498, 170, 84, 58, "s", 5, 1],
    ["21", 204, 289, 72, 52, "s", 4, 0],
    ["22", 313, 290, 72, 52, "s", 4, 0],
    ["53", 366, 339, 72, 52, "s", 4, 0],
    ["50", 508, 362, 84, 58, "s", 5, 1],
    ["20", 42, 320, 78, 190, "o", 10, 0],
    ["60", 232, 444, 100, 250, "s", 16, 0],
    ["52", 416, 494, 72, 52, "s", 4, 0],
    ["51", 533, 520, 58, 58, "r", 2, 1],
    ["12", 32, 559, 84, 58, "s", 6, 0],
    ["11", 28, 703, 84, 58, "s", 5, 0],
    ["10", 119, 672, 66, 120, "s", 8, 0]
   ],
   deco: [
    {"kind": "col", "x": 149, "y": 287, "w": 64, "h": 59, "label": ""},
    {"kind": "col", "x": 369, "y": 293, "w": 49, "h": 40, "label": ""},
    {"kind": "station", "x": 543, "y": 266, "w": 42, "h": 69, "label": "ст."},
    {"kind": "bar", "x": 464, "y": 584, "w": 159, "h": 179, "label": "БАР"}
   ]
  },
  // пятница и суббота: большой стол 60 разбирают, круглые столы переставляют
  weekend: {
   w: 600, h: 800,
   tables: [
    ["31", 31, 24, 84, 58, "s", 5, 0],
    ["32", 166, 29, 72, 52, "s", 4, 0],
    ["40", 392, 8, 64, 104, "s", 8, 0],
    ["41", 486, 10, 84, 58, "s", 5, 1],
    ["30", 36, 124, 84, 58, "s", 6, 0],
    ["33", 168, 114, 72, 52, "s", 4, 0],
    ["43", 395, 128, 58, 58, "r", 2, 0],
    ["42", 492, 108, 84, 58, "s", 5, 1],
    ["21", 198, 178, 84, 58, "s", 5, 0],
    ["22", 312, 178, 72, 52, "s", 4, 0],
    ["20", 42, 210, 78, 190, "o", 10, 0],
    ["52", 380, 233, 72, 52, "s", 4, 0],
    ["50", 506, 225, 84, 58, "s", 5, 1],
    ["53", 396, 324, 72, 52, "s", 4, 0],
    ["51", 508, 368, 58, 58, "r", 2, 1],
    ["12", 30, 492, 84, 58, "s", 6, 0],
    ["11", 38, 638, 58, 84, "s", 5, 0],
    ["10", 140, 650, 66, 120, "s", 8, 0]
   ],
   deco: [
    {"kind": "col", "x": 164, "y": 174, "w": 28, "h": 46, "label": ""},
    {"kind": "col", "x": 390, "y": 174, "w": 28, "h": 46, "label": ""},
    {"kind": "col", "x": 162, "y": 416, "w": 36, "h": 39, "label": ""},
    {"kind": "col", "x": 399, "y": 409, "w": 47, "h": 46, "label": ""},
    {"kind": "station", "x": 229, "y": 289, "w": 138, "h": 74, "label": "стейшн"},
    {"kind": "bar", "x": 470, "y": 472, "w": 130, "h": 321, "label": "БАР"}
   ]
  },
};
window.VIP = ['vip', 10];
window.hallFor = function (iso) {
  var wd = new Date(iso + 'T00:00:00').getDay();
  return (wd === 5 || wd === 6) && window.HALLS.weekend ? window.HALLS.weekend : window.HALLS.main;
};
// Разметка схемы: декор + столы. cls(id) — классы стола, inner(t) — содержимое кнопки стола.
window.hallDecoHtml = function (L) {
  var p = function (v, n) { return (v / n * 100).toFixed(3) + '%'; };
  return '<div class="hw-win"></div><span class="hw-lbl hw-winlbl">ОКНА В ПАРК</span><span class="hw-lbl hw-in">↓ ВХОД</span>' +
    L.deco.map(function (d) {
      return '<div class="hw-' + d.kind + '" style="left:' + p(d.x, L.w) + ';top:' + p(d.y, L.h) + ';width:' + p(d.w, L.w) + ';height:' + p(d.h, L.h) + '">' + (d.label || '') + '</div>';
    }).join('');
};
window.hallPos = function (L, t) {
  var p = function (v, n) { return (v / n * 100).toFixed(3) + '%'; };
  return 'left:' + p(t[1], L.w) + ';top:' + p(t[2], L.h) + ';width:' + p(t[3], L.w) + ';height:' + p(t[4], L.h) + ';border-radius:' + (t[5] === 'r' || t[5] === 'o' ? '999px' : '12px');
};
window.HALL_CSS = '.hw-win{position:absolute;right:0;top:1%;width:1.6%;height:58%;background:#6E9BFF;opacity:.8}' +
  '.hw-lbl{position:absolute;font-size:9px;font-weight:800;letter-spacing:.04em;pointer-events:none}' +
  '.hw-winlbl{right:2.5%;top:59.5%;color:#9DB9FF}.hw-in{left:44%;bottom:1%;color:#CDBFAF}' +
  '.hw-col{position:absolute;background:repeating-linear-gradient(45deg,#4A3F38 0 3px,#2A211C 3px 7px);border-radius:4px}' +
  '.hw-station{position:absolute;border:1.5px dashed #6B5E55;color:#A99A8E;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700}' +
  '.hw-bar{position:absolute;background:#3962B7;color:#F3E9DE;border-radius:12px;display:flex;align-items:center;justify-content:center;font-family:"Arian AMU",sans-serif;font-size:16px}';
(function () { var s = document.createElement('style'); s.textContent = window.HALL_CSS; document.head.appendChild(s); })();
