// 시험용: --stream 이면 끝나지 않고 80ms 마다 값이 바뀐 목록을 한 줄씩, 아니면 한 번만
const base = +(process.argv.find(a => a.startsWith('--base=')) || '--base=0').slice(7);
const line = n => console.log(JSON.stringify({ items: [{ id: 'p', title: `값 ${base + n}`, meta: [process.argv.includes('--stream') ? '흘려보내기' : '한 번'] }] }));
if (process.argv.includes('--stream')) { let n = 0; line(n); setInterval(() => line(++n), 80); } else line(0);
