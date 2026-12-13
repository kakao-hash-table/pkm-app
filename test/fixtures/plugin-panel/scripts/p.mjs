// 시험용: live --stream 이면 60ms 마다 한 줄, ctl 이면 받은 인자를 그대로 돌려줌
const room = (process.argv.find(a => a.startsWith('--room=')) || '--room=').slice(7);
if (process.argv[2] === 'ctl') console.log(JSON.stringify({ ok: true, room, args: process.argv.slice(3).filter(a => !a.startsWith('--')) }));
else { let n = 0; const line = () => console.log(JSON.stringify({ items: [], live: { room, n: n++ } })); line(); setInterval(line, 60); }
