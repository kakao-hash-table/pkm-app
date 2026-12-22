// 채점표: 판 장부 → 글. 숫자는 100판당 bb(운 뺀 것 = 실제 − 올인 운), ± 는 95% 범위
const kt = ms => new Date(ms + 9 * 36e5).toISOString().slice(0, 16).replace('T', ' ');
const SNIPE = Date.parse('2026-12-18T12:00:00+09:00');
export function score(J) {
const now = J.reduce((m, x) => Math.max(m, x.ms), 0);
const day = x => new Date(x.ms + 9 * 36e5).toISOString().slice(5, 10), v = x => x.net - (x.luck || 0), BL = { CO: 0, BTN: 0, SB: 0.5, BB: 1 };
const st = a => { const n = a.length; if (n < 2) return null; const m = a.reduce((s, x) => s + x, 0) / n, sd = Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1)); return { n, m, ci: 1.96 * sd / Math.sqrt(n) }; };
const f = (s, k = 100, p = 1) => s ? `${s.m * k >= 0 ? '+' : ''}${(s.m * k).toFixed(p)} ±${(s.ci * k).toFixed(p)}` : '-';
const verdict = s => !s ? '자료 없음' : s.m - s.ci > 0 ? '이득' : s.m + s.ci < 0 ? '손해' : '가를 수 없음';
const out = [], P = t => out.push(t), tbl = (head, rows) => { P('| ' + head.join(' | ') + ' |'); P('|' + head.map(() => '---').join('|') + '|'); for (const r of rows) P('| ' + r.join(' | ') + ' |'); P(''); };
const A = J.filter(x => x.ms >= SNIPE), W = J.filter(x => x.ms >= now - 7 * 864e5), B = J.filter(x => x.ms < SNIPE);
P(`# 채점표`); P(''); P(`갱신 ${kt(Date.now())} · 마지막 판 ${kt(now)} · 전체 ${J.length.toLocaleString()}판 · 저격 전용 이후(12-18 12시~) ${A.length.toLocaleString()}판`); P('');
P('숫자는 100판당 bb, 운 뺀 것(실제 − 올인 운), 레이크 낸 뒤. ± 는 95% 범위.'); P('');
const grp = (L, key) => { const g = {}; for (const x of L) { const k = key(x); if (k != null) (g[k] ||= []).push(x); } return g; };
const row = (k, a) => [k, a.length.toLocaleString(), f(st(a.map(v))), f(st(a.map(x => x.net))), (a.reduce((s, x) => s + (x.rake || 0), 0) / a.length * 100).toFixed(1), verdict(st(a.map(v)))];
P('## 1. 날짜별'); tbl(['날짜', '판', '운 뺀 것', '실제', '레이크', '합계 bb(실제)'], Object.entries(grp(W, day)).sort().map(([k, a]) => [k, a.length.toLocaleString(), f(st(a.map(v))), f(st(a.map(x => x.net))), (a.reduce((s, x) => s + (x.rake || 0), 0) / a.length * 100).toFixed(1), a.reduce((s, x) => s + x.net, 0).toFixed(0)]));
P('## 2. 방×인원 (저격 전용 이후)'); tbl(['방', '판', '운 뺀 것', '실제', '레이크', '판정'], Object.entries(grp(A, x => x.n ? `${x.room} ${x.n}인` : null)).sort().filter(([, a]) => a.length >= 200).map(([k, a]) => row(k, a)));
P('## 3. 방×인원 (최근 7일)'); tbl(['방', '판', '운 뺀 것', '실제', '레이크', '판정'], Object.entries(grp(W, x => x.n ? `${x.room} ${x.n}인` : null)).sort().filter(([, a]) => a.length >= 200).map(([k, a]) => row(k, a)));
P('## 4. 1:1 판정 (저격 전용 이후)'); { const rows = []; for (const r of ['피쉬', '초보', '중수1']) { const a = A.filter(x => x.room === r && x.n === 2), o = A.filter(x => x.room === r && x.n > 2), b = B.filter(x => x.room === r && x.n === 2); if (a.length < 100) continue; rows.push([r, a.length.toLocaleString(), f(st(a.map(v))), verdict(st(a.map(v))), f(st(o.map(v))), f(st(b.map(v)))]); } tbl(['방', '1:1 판', '1:1', '판정', '같은 기간 3·4인', '이전(12-10~18) 1:1'], rows); }
P('## 5. 테이블 기대값 구간별 (저격 전용 이후, 초보)'); { const c = x => x.tev == null ? null : x.tev < -2 ? 'a. −2 미만' : x.tev < 0 ? 'b. −2~0' : x.tev < 2 ? 'c. 0~2' : x.tev < 4 ? 'd. 2~4' : 'e. 4 이상'; tbl(['기대값', '판', '운 뺀 것', '실제', '레이크', '판정'], Object.entries(grp(A.filter(x => x.room === '초보'), c)).sort().map(([k, a]) => row(k.slice(3), a))); }
P('## 6. 예측 대 실제 (저격 전용 이후, 올인한 판, 판당 bb)'); { const rows = []; for (const [lo, hi] of [[-9, 0], [0, 0.1], [0.1, 0.3], [0.3, 0.6], [0.6, 1], [1, 2], [2, 4], [4, 99]]) { const a = A.filter(x => x.action === '올인' && x.d != null && x.d >= lo && x.d < hi); if (a.length < 30) continue; const r = st(a.map(x => v(x) + BL[x.pos])), p = a.reduce((s, x) => s + x.d, 0) / a.length; rows.push([`${lo}~${hi}`, a.length.toLocaleString(), (p >= 0 ? '+' : '') + p.toFixed(2), f(r, 1, 2), Math.abs(r.m - p) > r.ci ? (r.m < p ? '예측보다 나쁨' : '예측보다 좋음') : '맞음']); } tbl(['예측 이득', '판', '예측 평균', '실제', '판정'], rows); }
P('## 7. 판단 층별 (저격 전용 이후, 올인한 판, 판당 bb)'); { const rows = []; const add = (name, a) => { if (a.length < 30) return rows.push([name, a.length, '-', '-', '표본 부족']); const r = st(a.map(x => v(x) + BL[x.pos])), p = a.reduce((s, x) => s + (x.d || 0), 0) / a.length; rows.push([name, a.length.toLocaleString(), (p >= 0 ? '+' : '') + p.toFixed(2), f(r, 1, 2), Math.abs(r.m - p) > r.ci ? (r.m < p ? '예측보다 나쁨' : '예측보다 좋음') : '맞음']); }; const sh = A.filter(x => x.action === '올인' && x.d != null);
  add('표 그대로', sh.filter(x => !x.ch)); add('상대 맞춤으로 바꿈', sh.filter(x => x.ch)); add('나 상대 기능 쓰임', sh.filter(x => x.vsme)); add('잭팟 층 쓰임', sh.filter(x => x.jp)); add('손해 예측인데 올인(계단·바닥 규칙)', sh.filter(x => x.d < 0)); tbl(['층', '판', '예측 평균', '실제', '판정'], rows);
  const fo = A.filter(x => x.action === '폴드' && x.d > 0), n = A.filter(x => x.d != null).length; P(`이득 예측인데 접은 판 ${fo.length.toLocaleString()}판, 합 ${fo.reduce((s, x) => s + x.d, 0).toFixed(0)}bb (판단 100번당 ${(fo.reduce((s, x) => s + x.d, 0) / n * 100).toFixed(2)}bb).`); P(''); }
P('## 8. 중수1 (전 기간 / 저격 전용 이후)'); tbl(['인원', '전 기간 판', '전 기간', '이후 판', '이후', '레이크'], [2, 3, 4].map(n => { const a = J.filter(x => x.room === '중수1' && x.n === n), b = A.filter(x => x.room === '중수1' && x.n === n); return [n + '인', a.length.toLocaleString(), f(st(a.map(v))), b.length.toLocaleString(), f(st(b.map(v))), a.length ? (a.reduce((s, x) => s + (x.rake || 0), 0) / a.length * 100).toFixed(1) : '-']; }));
return out.join('\n');
}
