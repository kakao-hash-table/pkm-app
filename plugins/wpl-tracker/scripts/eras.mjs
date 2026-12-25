// 전략별 히스토리 — 지금까지 쓴 전략을 크게 묶고, 그동안의 판을 결과·운·실력·블라인드·레이크로 나눔. 계산만 함
//   실력 = 결과 − 운 + 레이크. 채널과 인원이 다르면 그냥 견줄 수 없어서, 같은 채널·인원의 전체 평균과 견준 차이(gap)도 냄
const T = s => Date.parse(`2026-${s.replace(' ', 'T')}:00+09:00`);
export const ERAS = [
  { id: 'chart', at: T('11-27 00:00'), name: '범위표대로', what: '방 등급마다 정해 둔 표대로만 올인·폴드. 이때 기록에는 운과 레이크가 없어요' },
  { id: 'match', at: T('12-10 00:00'), name: '범위표 + 상대 맞춤', what: '상대의 올인·콜 빈도로 표를 고쳐 쳐요. 채널마다 표를 따로 두고 내시표도 쓰기 시작했어요' },
  { id: 'steps', at: T('12-16 14:16'), name: '스몰·빅 단계', what: '스몰 올인과 빅 콜의 폭을 상대 반응을 보며 한 단계씩 바꿔요' },
  { id: 'snipe', at: T('12-18 12:03'), name: '방 골라 앉기', what: '치는 법은 단계 그대로, 기준을 넘는 방에만 앉아요. 12-21부터 나에게만 다르게 콜하는 사람과 잭팟도 계산에 넣었어요' },
  { id: 'flex', at: T('12-22 20:07'), name: '유연 맞춤', what: '맞춤이 빗나가면 줄이고 맞으면 넓혀요. 여러 명이 올인하면 맞춤 콜을 하지 않아요. 12-23부터 종합 점수로 앉아요' },
  { id: 'nash2', at: T('12-23 19:47'), name: '둘뿐이면 내시', what: '방에 둘만 남으면 맞춤 없이 내시표로 치고, 오래되면 나가요' },
  { id: 'tight', at: T('12-24 20:28'), name: '프로·중수 콜 조이기', what: '프로·중수 3·4명 방에서 맞춤으로 넓힌 콜을 껐어요. 12-25 아침부터 올인이 잦은 사람에게만 다시 넓혔어요' },
  { id: 'type', at: T('12-25 14:49'), name: '유형별 대응', what: '프로방에서 올인이나 콜 폭이 뚜렷이 다른 사람은 내시로 묶지 않고 유형에 맞게 쳐요' },
  { id: 'lab', at: T('12-26 01:24'), name: 'AI 전략 시험', what: '상대를 반씩 나눠 지금 전략과 새 전략을 함께 쓰고, 나은 쪽을 골라요' },
];
const Z = () => ({ n: 0, net: 0, luck: 0, rake: 0, took: 0, tookN: 0, gave: 0, gaveN: 0, won: 0, s: 0, q: 0, nl: 0, gap: 0 });
/** 판 하나의 운 뺀 결과. 운 기록이 없으면 null */
export const clean = h => h.lu === undefined ? null : h.net - (h.lu?.[1] || 0);
const okay = h => h.net != null && Math.abs(h.net) <= 60 && h.n >= 2 && h.lv, cell = h => `${h.lv}|${h.n}`;
function put(x, h, avg) {
  x.n++; x.net += h.net; x.won += h.net * (h.bb || 0); x.rake += h.rake || 0; if (h.st === 's') { x.took += h.net; x.tookN++; } else if (h.st === 't') { x.gave += h.net; x.gaveN++; }
  const v = clean(h); if (v == null) { x.nl++; return; } x.luck += h.lu?.[1] || 0; const k = v + (h.rake || 0); x.s += k; x.q += k * k; if (avg) x.gap += k - avg[cell(h)];
}
function view(x) {
  const m = x.n - x.nl, f = v => +(v / x.n * 100).toFixed(1), a = m ? x.s / m : 0, ci = m > 1 ? +(196 * Math.sqrt(Math.max(0, x.q / m - a * a) / m)).toFixed(1) : null;
  return { n: x.n, net: f(x.net), sum: Math.round(x.net), won: Math.round(x.won), known: m, luck: m ? +(x.luck / m * 100).toFixed(1) : null, skill: m ? +(a * 100).toFixed(1) : null, ci, gap: m ? +(x.gap / m * 100).toFixed(1) : null, rake: f(x.rake), took: f(x.took), tookN: x.tookN, gave: f(x.gave), gaveN: x.gaveN };
}
/** 전략 구간 — 정해 둔 것 뒤에 전략 시험이 채택한 것(adds: [{ at, name, what }])을 이어 붙임 */
export const erasOf = (adds = []) => [...ERAS, ...adds.map((a, i) => ({ id: `add${i}`, ...a }))].sort((a, b) => a.at - b.at);
/** 판 → 전략마다 { …구간, from, to, all, by: 채널별 } 새것부터 */
export function byEra(rows, adds) {
  const E = erasOf(adds), R = [...rows].filter(okay), avg = {}; for (const h of R) { const v = clean(h); if (v == null) continue; const a = avg[cell(h)] ||= [0, 0]; a[0] += v + (h.rake || 0); a[1]++; } for (const k in avg) avg[k] = avg[k][0] / avg[k][1];
  const B = E.map(() => ({ all: Z(), ch: {}, a: Infinity, z: 0 })); for (const h of R) { let i = E.length - 1; while (i >= 0 && E[i].at > h.ms) i--; if (i < 0) continue; const b = B[i]; put(b.all, h, avg); put(b.ch[h.lv] ||= Z(), h, avg); b.a = Math.min(b.a, h.ms); b.z = Math.max(b.z, h.ms); }
  return E.map((e, i) => ({ id: e.id, at: e.at, name: e.name, what: e.what, now: i === E.length - 1, from: B[i].a, to: B[i].z, all: B[i].all.n ? view(B[i].all) : null, ch: Object.entries(B[i].ch).sort((p, q) => q[1].n - p[1].n).map(([name, x]) => ({ name, ...view(x) })) })).filter(e => e.all || e.now).reverse();
}
