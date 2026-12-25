// Decorative landscapes, drawn on one 400 × 168 grid. Keep paths and pigments local.
const ink = '#263f50', teal = '#35716d', leaf = '#619687', jade = '#9bc3ad';
const paper = '#fff6e3', clay = '#cb6045', gold = '#ecab55';
const path = (d, fill) => `<path d="${d}" fill="${fill}"/>`;
const line = (d, stroke=ink, width=2) =>
  `<path d="${d}" stroke="${stroke}" stroke-width="${width}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
const circle = (x,y,r,fill) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 168">${body}</svg>`;
const tree = (x,y,scale=1,fill=teal) => `<g transform="translate(${x} ${y}) scale(${scale})">
  ${path('M0 -66 Q-5 -64 -13 -31 Q-19 -8 0 -8 Q18 -8 12 -32 Q5 -65 0 -66',fill)}
  ${line('M0 0V-42 M0 -18l-7 -10 M0 -25l6 -9',ink,1.6)}</g>`;
const birds = (x,y) => `<g transform="translate(${x} ${y})">${line('M0 0q7 -1 11 5q3 -7 10 -9 M31 11q5 -1 8 3q1 -5 8 -7 M-28 13q4 0 7 3q2 -5 7 -5',teal,2.2)}</g>`;
const sky = (sunX,sunY,birdX) =>
  circle(sunX,sunY,29,'#f3ba70') + birds(birdX,31) +
  path('M12 112 Q65 104 109 72 T174 61 Q225 95 254 81 Q303 45 339 78 Q361 99 390 107 L370 123 L38 122Z','#b5c7cf') +
  path('M23 118 Q85 84 128 92 T226 85 Q301 41 352 94 L393 117 L371 131 L41 127Z',jade) +
  path('M18 120 Q66 106 115 113 T209 104 Q275 78 311 96 T392 118 Q354 139 213 145 Q82 142 18 120Z','#7faea6') +
  line('M86 124h47m-30 5h48m122 -7h46m-27 6h34',paper,1.6);
const island = path('M14 122Q58 111 79 113T133 125Q99 131 14 122M280 120Q325 102 377 113L396 120Q342 128 280 120',teal);
const ripples = line('M95 146h56m9 0h13m28 0h53m-101 8h72m44 -10h26',leaf,2.2);
const windows = (x,y,columns) => Array.from({length:columns},(_,i)=>
  `<rect x="${x+i*15}" y="${y}" width="8" height="13" rx="2" fill="${ink}"/>`).join('');
const campus = sky(286,51,92) +
  tree(296,109,1.1,leaf) + tree(116,116,1.15) + tree(95,118,0.74,leaf) +
  path('M119 77L179 60H306V122H119Z',paper) +
  path('M112 77L147 57H306L315 77Z',teal) + path('M216 77H284V122H216Z','#dfcab0') +
  windows(130,86,3) + windows(241,86,4) +
  path('M171 123V48L201 27L231 48V123Z',paper) +
  path('M231 48H252V123H231Z','#e6d6c0') +
  path('M163 53L201 23H224L260 53H231L201 31L171 53Z',ink) +
  circle(201,61,11,leaf) + line('M195 61h12M201 55v12',paper,4) +
  path('M185 122V101a16 16 0 0 1 32 0V122',ink) + line('M201 87v35','#81bdb8') +
  path('M54 130Q128 110 182 119T271 114Q339 104 384 124Q284 145 54 130Z',leaf) +
  path('M193 118H210Q198 129 235 134L271 143H212Q196 138 180 134Q162 125 193 118Z',paper) +
  tree(278,128,1.15,teal) + tree(307,127,.7) + tree(143,129,.6) + island + ripples;
const beacon = sky(155,52,278) +
  path('M94 134L141 110L167 112L199 92L238 99L291 129L249 141Z',teal) +
  path('M184 113L193 48H220L230 113Z',paper) +
  path('M186 97L189 78H224L227 97ZM191 64L193 48H220L222 64Z',clay) +
  path('M211 49L215 113H230L220 49Z','#263f5033') +
  path('M190 45V27H223V45Z',ink) + path('M195 42V30H218V42Z','#ffd278') +
  line('M206 30v12M206 17V9M183 42v9h48v-9M184 46h46',ink,2.8) +
  path('M184 28L206 13L229 28Z',clay) +
  line('M205 70v4M204 88v4M204 106v7',ink,4) +
  path('M234 114v-18l17 -12 19 12v18',paper) + path('M227 98L251 81L277 98Z',clay) +
  windows(247,101,1) + tree(287,120,.85) + tree(302,120,.5,leaf) +
  path('M103 134Q177 91 220 116Q246 108 270 119L316 133L243 140Z',ink) +
  island + ripples;
const bridge = sky(253,48,124) + tree(108,119,1.14) + tree(85,117,.72,leaf) +
  tree(295,117,1.23) + tree(320,115,.65,leaf) +
  path('M67 118Q194 26 333 118L297 122Q271 87 253 118L240 118C235 71 165 71 160 118H147Q130 87 101 121Z',clay) +
  line('M64 116Q198 18 336 116',paper,6) +
  line('M64 112Q198 14 336 112M65 103Q198 5 335 103M91 87v8M117 72v8M143 62v8M171 56v8M200 54v8M228 56v8M255 62v8M282 72v8M310 87v8',ink,2.3) +
  line('M161 117C167 72 232 72 239 117',gold,4) +
  island + tree(60,120,.46) + tree(348,121,.55) + ripples +
  line('M156 126l19 2m48 1l25 -2m-62 8h22',paper,2.2);
// The neutral patient cover is used before we know the plan or for non-exercise care.
const kidney = path('M194 62C202 49 192 36 177 40C156 46 155 84 173 89C188 94 192 80 185 72C180 65 190 69 194 62Z','#e27b93') +
  line('M186 64Q199 64 197 88','#bd5775',3);
const folio = circle(214,84,77,'#ffe3eb') +
  path('M13 125Q75 79 176 123T382 104Q315 181 167 145Q82 111 13 144Z','#f7b5c9') +
  path('M101 116Q85 81 58 85Q68 115 101 116M110 119Q93 84 114 61Q129 90 110 119M294 113Q307 78 336 83Q328 107 294 113Z',jade) +
  '<g transform="rotate(-7 200 85)">' +
  '<rect x="136" y="15" width="128" height="134" rx="14" fill="#ce6887"/><rect x="142" y="13" width="116" height="130" rx="10" fill="#fff6f0"/>' +
  path('M178 12Q200 8 222 12L222 24H178Z','#cd9a78') +
  kidney + '<g transform="translate(400) scale(-1 1)">' + kidney + '</g>' +
  line('M166 107H234M166 121H212','#d9ada1',5) + '</g>' +
  path('M89 140C156 111 209 185 357 122C271 185 152 131 89 150Z','#f58cac');
export const landscapes = Object.fromEntries(Object.entries({admin:campus,doctor:beacon,health_manager:bridge,patient:folio})
  .map(([key,art])=>[key,svg(art).replace(/>\s+</g,'><')]));
// Secondary pages carry only fine, non-numeric contours, never behind clinical charts.
export const contours = svg('<g opacity=".15">' + birds(294,32) + Array.from({length:9},(_,i) =>
  line(`M${3+i*11} ${144+i*6} C170 ${145+i*4} 200 ${46+i*8} 320 ${55+i*7} S407 ${38+i*9} 437 ${18+i*9}`,'#66968e',1.3)).join('') + '</g>');
