export function drawBlueprint(canvas) {
  const c = canvas.getContext('2d'), { width, height } = canvas;
  c.fillStyle = '#1c2931';
  c.fillRect(0, 0, width, height);
  const field = c.createRadialGradient(610, 380, 10, 560, 450, 610);
  field.addColorStop(0, '#2b3c44');
  field.addColorStop(1, '#18242b');
  c.fillStyle = field;
  c.fillRect(0, 0, width, height);
  function line(x, y, endX, endY, color, weight = 1) {
    c.beginPath(); c.moveTo(x, y); c.lineTo(endX, endY); c.strokeStyle = color; c.lineWidth = weight; c.stroke();
  }
  for (let x = 20; x < width; x += 25) line(x, 0, x, height, x % 100 === 20 ? '#58707b37' : '#46616e29');
  for (let y = 20; y < height; y += 25) line(0, y, width, y, y % 100 === 20 ? '#58707b37' : '#46616e29');
  c.save();
  c.translate(128, 165);
  const wall = '#e3e6db', border = '#9baeb1', amber = '#e8a276', green = '#9cb4aa';
  const roomFill = (x, y, w, h, tint) => {
    c.fillStyle = tint; c.fillRect(x, y, w, h);
  };
  roomFill(0, 0, 292, 252, '#95aeb523');
  roomFill(295, 0, 211, 252, '#a09a8527');
  roomFill(509, 0, 213, 252, '#97a99a24');
  roomFill(0, 254, 722, 88, '#92a09b13');
  roomFill(0, 343, 378, 218, '#7da0a23d');
  roomFill(381, 343, 144, 218, '#b3989a22');
  roomFill(528, 343, 195, 218, '#95aeb51e');
  c.lineCap = 'square';
  const segments = [
    [0, 0, 71, 0], [137, 0, 351, 0], [427, 0, 563, 0], [631, 0, 725, 0], [0, 0, 0, 560], [725, 0, 725, 270],
    [725, 334, 725, 560], [0, 560, 94, 560], [164, 560, 425, 560], [486, 560, 581, 560], [644, 560, 725, 560],
    [293, 0, 293, 252], [507, 0, 507, 252], [379, 344, 379, 560], [527, 344, 527, 560],
    [0, 252, 149, 252], [211, 252, 350, 252], [410, 252, 584, 252], [646, 252, 725, 252],
    [0, 344, 151, 344], [212, 344, 418, 344], [472, 344, 595, 344], [657, 344, 725, 344],
  ];
  for (const points of segments) line(...points, wall, 6);
  for (const [a, b] of [[71, 137], [351, 427], [563, 631]]) {
    line(a, -3, b, -3, amber, 2); line(a, 3, b, 3, amber, 2);
  }
  for (const [a, b] of [[94, 164], [425, 486], [581, 644]]) {
    line(a, 557, b, 557, amber, 2); line(a, 563, b, 563, amber, 2);
  }
  const door = (x, y, width, flip) => {
    c.save(); c.translate(x, y); c.scale(1, flip ? -1 : 1);
    line(0, 0, 0, width, border, 1.8);
    c.beginPath(); c.arc(0, 0, width, 0, Math.PI / 2); c.strokeStyle = border; c.lineWidth = 1.4; c.stroke();
    c.restore();
  };
  for (const [x, y, w, flip] of [[149, 252, 62, true], [350, 252, 60, true], [584, 252, 62, true],
    [151, 344, 61, false], [418, 344, 54, false], [595, 344, 62, false]]) door(x, y, w, flip);
  c.save(); c.translate(725, 270); c.rotate(Math.PI / 2); door(0, 0, 64, false); c.restore();
  const rect = (x, y, w, h, color = border) => {
    c.strokeStyle = color; c.lineWidth = 1.65; c.strokeRect(x, y, w, h);
  };
  function bed(x, y, w, h) {
    rect(x, y, w, h, green);
    rect(x + 6, y + 7, w / 2 - 10, 23);
    rect(x + w / 2 + 4, y + 7, w / 2 - 10, 23);
    line(x, y + 41, x + w, y + 41, border);
    rect(x + w + 10, y, 25, 26);
  }
  bed(44, 40, 97, 127); bed(588, 400, 84, 111);
  rect(315, 20, 169, 44, green); rect(440, 64, 44, 81, green);
  for (const x of [337, 359, 381]) rect(x, 32, 11, 14);
  rect(569, 72, 92, 65, green);
  for (const x of [582, 623]) for (const y of [54, 137]) rect(x, y, 23, 18);
  rect(45, 383, 99, 134, green); rect(47, 388, 77, 38); rect(47, 432, 77, 38); rect(47, 476, 77, 36);
  rect(160, 410, 82, 64, green); rect(394, 364, 36, 36); rect(470, 495, 41, 48); rect(393, 477, 51, 65, green);
  c.textAlign = 'center'; c.fillStyle = '#b9cbc7'; c.font = '17px system-ui';
  for (const [name, x, y] of [['BEDROOM', 196, 125], ['KITCHEN', 392, 175], ['DINING', 620, 180],
    ['HALL', 351, 304], ['LIVING', 287, 454], ['BATH', 455, 432], ['BEDROOM', 626, 540]]) c.fillText(name, x, y);
  c.restore();
  c.setLineDash([6, 4]);
  for (const x of [128, 421, 635, 853]) line(x, 125, x, 807, '#9cb4aa48');
  for (const y of [165, 417, 509, 725]) line(94, y, 900, y, '#9cb4aa48');
  c.setLineDash([]);
  c.fillStyle = '#dbae91'; c.font = '18px monospace'; c.textAlign = 'center';
  for (const [i, x] of [128, 421, 635, 853].entries()) {
    c.beginPath(); c.arc(x, 116, 16, 0, Math.PI * 2); c.strokeStyle = '#a7b6ad7a'; c.stroke(); c.fillText(String(i + 1), x, 122);
  }
  line(128, 778, 853, 778, '#c09b87bb', 1.2);
  for (const x of [128, 853]) line(x - 5, 785, x + 5, 771, '#c09b87', 2);
  c.fillStyle = '#9db1b4'; c.font = '16px monospace'; c.fillText('GROUND FLOOR', 492, 820);
}
