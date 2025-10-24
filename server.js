const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(cors());
app.use(bodyParser.json());

// simples middleware de autenticação por API key
const API_KEY = process.env.API_KEY || 'devkey';
function requireApiKey(req, res, next) {
  // permitir acesso estático à raiz e a página inicial sem header
  if (!req.path.startsWith('/api/')) return next();
  const key = req.headers['x-api-key'] || req.query.api_key;
  if (!key || key !== API_KEY) return res.status(401).json({ error: 'Unauthorized' });
  next();
}
app.use(requireApiKey);

// servir arquivos estáticos (frontend)
const publicDir = path.resolve(__dirname);
app.use('/', express.static(publicDir));

// banco SQLite
const dbFile = path.join(__dirname, 'data.db');
const db = new sqlite3.Database(dbFile);

// inicializar tabela
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS transacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL,
    tipo TEXT NOT NULL,
    categoria TEXT NOT NULL,
    valor REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
});

// endpoints
app.get('/api/transacoes', (req, res) => {
  // suportar filtros ?from=YYYY-MM-DD&to=YYYY-MM-DD
  const from = req.query.from;
  const to = req.query.to;
  let sql = 'SELECT id, data, tipo, categoria, valor, created_at FROM transacoes';
  const params = [];
  if (from && to) {
    sql += ' WHERE date(data) BETWEEN date(?) AND date(?)';
    params.push(from, to);
  } else if (from) {
    sql += ' WHERE date(data) >= date(?)'; params.push(from);
  } else if (to) { sql += ' WHERE date(data) <= date(?)'; params.push(to); }
  sql += ' ORDER BY id ASC';
  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

app.post('/api/transacao', (req, res) => {
  const { data, tipo, categoria, valor } = req.body;
  if (!data || !tipo || !categoria || typeof valor === 'undefined') return res.status(400).json({ error: 'Dados incompletos' });
  // validações básicas
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return res.status(422).json({ error: 'Formato de data inválido, use YYYY-MM-DD' });
  if (!['receita','despesa'].includes(tipo)) return res.status(422).json({ error: 'Tipo inválido' });
  const numVal = Number(valor);
  if (isNaN(numVal) || !isFinite(numVal)) return res.status(422).json({ error: 'Valor inválido' });

  const stmt = db.prepare('INSERT INTO transacoes (data, tipo, categoria, valor) VALUES (?, ?, ?, ?)');
  stmt.run(data, tipo, categoria, numVal, function(err) {
    if (err) return res.status(500).json({ error: err.message });
    const inserted = { id: this.lastID, data, tipo, categoria, valor: numVal };
    io.emit('transacao:created', inserted);
    res.status(201).json(inserted);
  });
  stmt.finalize();
});

// endpoint para sincronização em lote (recebe array de transações locais)
app.post('/api/transacoes/sync', async (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  if (!items.length) return res.status(400).json({ error: 'Nenhum item para sincronizar' });
  const results = [];
  // processar sequencialmente para simplificar o controle de DB
  for (const it of items) {
    const { _clientId, data, tipo, categoria, valor } = it;
    if (!data || !tipo || !categoria || typeof valor === 'undefined') continue;
    // validar minimamente
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !['receita','despesa'].includes(tipo) || isNaN(Number(valor))) continue;
    // buscar duplicata por igualdade de campos (valor aproximado)
    const existing = await new Promise((resolve) => db.get('SELECT id, data, tipo, categoria, valor FROM transacoes WHERE data=? AND tipo=? AND categoria=? AND ABS(valor - ?) < 0.001 LIMIT 1', [data, tipo, categoria, Number(valor)], (err,row)=>resolve(err?null:row)));
    if (existing) {
      results.push({ status:'existing', id: existing.id, data: existing, clientId: _clientId || null });
      continue;
    }
    // inserir
    const inserted = await new Promise((resolve, reject) => {
      const stmt = db.prepare('INSERT INTO transacoes (data, tipo, categoria, valor) VALUES (?, ?, ?, ?)');
      stmt.run(data, tipo, categoria, Number(valor), function(err) {
        if (err) return resolve({ error: err.message });
        const rec = { id: this.lastID, data, tipo, categoria, valor: Number(valor) };
        io.emit('transacao:created', rec);
        resolve(rec);
      });
      stmt.finalize();
    });
    if (inserted && inserted.error) results.push({ status: 'error', error: inserted.error, clientId: _clientId || null });
    else results.push({ status:'inserted', data: inserted, clientId: _clientId || null });
  }
  res.json({ ok:true, results });
});

// helpers estatísticos para projeções (similar ao cliente)
function median(arr) {
  const a = arr.filter(v=>isFinite(v)).slice().sort((x,y)=>x-y);
  const n = a.length;
  if (n===0) return 0;
  const mid = Math.floor(n/2);
  return n%2===1 ? a[mid] : (a[mid-1]+a[mid])/2;
}
function iqrFilter(arr) {
  const a = arr.filter(v=>isFinite(v)).slice().sort((x,y)=>x-y);
  const n = a.length;
  if (n < 4) return arr.slice();
  const q1 = a[Math.floor((n-1)*0.25)];
  const q3 = a[Math.floor((n-1)*0.75)];
  const iqr = q3 - q1;
  const low = q1 - 1.5 * iqr;
  const high = q3 + 1.5 * iqr;
  return arr.map(v => (v < low || v > high) ? null : v);
}
function trimmedFilter(arr, frac = 0.1) {
  const n = arr.length;
  if (n < 4) return arr.slice();
  const idxs = arr.map((v,i)=>({v,i})).filter(x=>isFinite(x.v)).sort((a,b)=>a.v-b.v);
  const remove = Math.floor(n * frac);
  const keep = new Set(idxs.slice(remove, Math.max(remove, idxs.length - remove)).map(x=>x.i));
  return arr.map((v,i)=> keep.has(i) ? v : null );
}

function computeProjectionsFromMonths(months, gastos, opts={}){
  const n = gastos.length;
  const mediana12 = median(gastos);
  const last6 = gastos.slice(-6);
  const mediana6 = median(last6.length ? last6 : gastos);
  const soma = gastos.reduce((a,b)=>a+(isFinite(b)?b:0),0);
  const mediaSimples = (n ? soma / n : 0);
  const mediaMovel = (last6.length ? last6.reduce((a,b)=>a+(isFinite(b)?b:0),0)/last6.length : mediaSimples);

  // outlier handling
  let cleaned;
  if (opts.removeOutliers) cleaned = (opts.method==='trim')? trimmedFilter(gastos,0.1) : iqrFilter(gastos);
  else cleaned = gastos.slice();

  // seasonal indices
  const seasonalSums = Array(12).fill(0);
  const seasonalCount = Array(12).fill(0);
  for (let i=0;i<n;i++){
    const m = months[i].month - 1;
    if (isFinite(gastos[i])){ seasonalSums[m] += gastos[i]; seasonalCount[m] += 1; }
  }
  const overallMeanSeason = seasonalSums.reduce((a,b)=>a+b,0) / Math.max(1, seasonalCount.reduce((a,b)=>a+b,0));
  const seasonalMul = seasonalSums.map((s,i)=> seasonalCount[i]? (overallMeanSeason? s/seasonalCount[i]/overallMeanSeason : 1) : 1);

  // deseasonalize
  const xs_ds=[]; const ys_ds=[];
  for (let i=0;i<n;i++){
    const m = months[i].month - 1; const mul = seasonalMul[m]||1;
    if (!isFinite(gastos[i])) continue;
    xs_ds.push(i); ys_ds.push(gastos[i]/mul);
  }

  let a=0,b=0,se=0;
  if (ys_ds.length >= 2){
    const nn = ys_ds.length; const meanX = xs_ds.reduce((s,x)=>s+x,0)/nn; const meanY = ys_ds.reduce((s,y)=>s+y,0)/nn;
    let num=0,den=0; for (let i=0;i<nn;i++){ num += (xs_ds[i]-meanX)*(ys_ds[i]-meanY); den += (xs_ds[i]-meanX)*(xs_ds[i]-meanX); }
    b = den===0?0:num/den; a = meanY - b*meanX;
    let ssr=0; for (let i=0;i<nn;i++){ const pred = a + b*xs_ds[i]; const r = ys_ds[i]-pred; ssr += r*r; }
    const dof = Math.max(1, nn-2); se = Math.sqrt(ssr/dof);
  }

  const forecast=[]; const forecastCI=[];
  for (let f=1; f<=3; f++){
    const xpred = n-1 + f; let yds = a + b*xpred; if (!isFinite(yds)) yds = mediaSimples;
    const future = new Date(); future.setMonth(future.getMonth()+f); const m = future.getMonth(); const mul = seasonalMul[m] || 1; const yfinal = Math.max(0, yds * mul);
    forecast.push(yfinal);
    let ci=0;
    if (se>0 && ys_ds.length>=2){ const nn = ys_ds.length; const meanX = xs_ds.reduce((s,x)=>s+x,0)/nn; const sxx = xs_ds.reduce((s,x)=>s + Math.pow(x-meanX,2),0); const se_pred = se * Math.sqrt(1 + 1/nn + (Math.pow(xpred - meanX,2) / Math.max(1,sxx))); ci = 1.96 * se_pred * (mul || 1); }
    forecastCI.push(ci);
  }

  return { mediaSimples, mediaMovel, mediana12, mediana6, forecast, forecastCI, usedPoints: ys_ds.length, se, seasonalMul };
}

// simple additive Holt-Winters implementation (seasonal length default 12)
function holtWintersForecast(series, seasonLen = 12, h = 3, alpha = 0.2, beta = 0.05, gamma = 0.1) {
  const n = series.length;
  // need at least two seasons to initialize
  if (n < seasonLen * 2) return null;
  const seasons = Math.floor(n / seasonLen);
  // compute season averages
  const seasonAverages = [];
  for (let j = 0; j < seasons; j++) {
    let sum = 0; let count = 0;
    for (let i = 0; i < seasonLen; i++) { const v = series[j*seasonLen + i]; if (isFinite(v)) { sum += v; count++; } }
    seasonAverages.push(count ? sum / count : 0);
  }
  const seasonal = Array(seasonLen).fill(0);
  // initial seasonal components (additive)
  for (let i = 0; i < seasonLen; i++) {
    let sum = 0; let cnt = 0;
    for (let j = 0; j < seasons; j++) {
      const v = series[j*seasonLen + i]; if (!isFinite(v)) continue; sum += (v - seasonAverages[j]); cnt++; }
    seasonal[i] = cnt ? (sum / cnt) : 0;
  }
  // initial level and trend
  let level = series[0] - seasonal[0];
  // estimate trend by average change across first season
  let trend = 0;
  if (n >= seasonLen*2) {
    let sumt = 0; let cntt = 0;
    for (let i = 0; i < seasonLen; i++) {
      const v1 = series[i]; const v2 = series[i+seasonLen]; if (isFinite(v1) && isFinite(v2)) { sumt += (v2 - v1); cntt++; }
    }
    trend = cntt ? (sumt / cntt / seasonLen) : 0;
  }

  const fitted = [];
  let se = 0;
  for (let t = 0; t < n; t++) {
    const val = series[t];
    const sidx = t % seasonLen;
    const lastLevel = level;
    if (!isFinite(val)) {
      // propagate without update
      level = level + trend;
    } else {
      const seasonalComp = seasonal[sidx] || 0;
      const newLevel = alpha * (val - seasonalComp) + (1 - alpha) * (level + trend);
      const newTrend = beta * (newLevel - level) + (1 - beta) * trend;
      const newSeasonal = gamma * (val - newLevel) + (1 - gamma) * seasonalComp;
      level = newLevel; trend = newTrend; seasonal[sidx] = newSeasonal;
      const fittedVal = level + seasonal[sidx];
      fitted.push(fittedVal);
    }
  }
  // residual std error
  if (fitted.length > 1) {
    let ssr = 0; let cnt = 0;
    for (let i = 0; i < fitted.length; i++) { const obs = series[i]; if (!isFinite(obs)) continue; const r = obs - fitted[i]; ssr += r*r; cnt++; }
    const dof = Math.max(1, cnt - 2); se = Math.sqrt(ssr / dof);
  }
  // forecasts
  const forecasts = [];
  const forecastCI = [];
  for (let m = 1; m <= h; m++) {
    const idx = (n + m - 1) % seasonLen;
    const f = level + m * trend + seasonal[idx];
    forecasts.push(Math.max(0, f));
    // approximate CI using se
    const ci = se ? 1.96 * se : 0;
    forecastCI.push(ci);
  }
  return { forecast: forecasts, forecastCI, usedPoints: fitted.length, se, seasonalMul: seasonal };
}

// endpoint que retorna projeções (JSON)
app.get('/api/projecoes', (req,res) => {
  // aceitar filtros opcionais: from,to,tipo,categoria
  const now = new Date();
  // se o usuário passou from/to, use esse intervalo; senão, use últimos 12 meses
  const qFrom = req.query.from; const qTo = req.query.to;
  let start, end;
  if (qFrom && qTo) {
    start = new Date(qFrom); end = new Date(qTo);
  } else {
    start = new Date(now.getFullYear(), now.getMonth()-11, 1);
    end = new Date(now.getFullYear(), now.getMonth()+1, 0);
  }
  // construir lista de meses entre start e end (inclusive)
  const months = [];
  const cur = new Date(start.getFullYear(), start.getMonth(), 1);
  const endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
  while (cur <= endMonth) {
    months.push({ year: cur.getFullYear(), month: cur.getMonth()+1, key: `${cur.getFullYear()}-${String(cur.getMonth()+1).padStart(2,'0')}` });
    cur.setMonth(cur.getMonth()+1);
    // safety cap to avoid runaway loops
    if (months.length > 36) break;
  }
  const startStr = start.toISOString().slice(0,10); const endStr = end.toISOString().slice(0,10);

  // montar cláusula WHERE dinâmicamente
  let where = ' WHERE date(data) BETWEEN date(?) AND date(?)';
  const params = [startStr, endStr];
  if (req.query.tipo) { where += ' AND tipo = ?'; params.push(req.query.tipo); }
  if (req.query.categoria) { where += ' AND categoria = ?'; params.push(req.query.categoria); }

  const sql = 'SELECT data, tipo, valor FROM transacoes' + where;
  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const totals = months.map(m => ({ receita:0, despesa:0 }));
    rows.forEach(r => {
      const d = new Date(r.data); const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
      const idx = months.findIndex(mm => mm.key === key);
      if (idx !== -1) {
        if (r.tipo === 'receita') totals[idx].receita += Number(r.valor);
        else if (r.tipo === 'despesa') totals[idx].despesa += Number(r.valor);
      }
    });
    const gastos = totals.map(t => Number(t.despesa));
    const algo = req.query.algorithm || req.query.algo || 'linear';
    let proj = null;
    if (algo === 'holt') {
      const hw = holtWintersForecast(gastos, 12, 3);
      if (hw) {
        proj = { mediaSimples: gastos.reduce((a,b)=>a+(isFinite(b)?b:0),0)/Math.max(1,gastos.length), mediaMovel: gastos.slice(-6).reduce((a,b)=>a+(isFinite(b)?b:0),0)/Math.max(1,Math.min(6,gastos.length)), mediana12: median(gastos), mediana6: median(gastos.slice(-6)), forecast: hw.forecast, forecastCI: hw.forecastCI, usedPoints: hw.usedPoints, se: hw.se, seasonalMul: hw.seasonalMul };
      } else {
        proj = computeProjectionsFromMonths(months, gastos, { removeOutliers: req.query.removeOutliers === '1', method: req.query.method || 'iqr' });
      }
    } else {
      proj = computeProjectionsFromMonths(months, gastos, { removeOutliers: req.query.removeOutliers === '1', method: req.query.method || 'iqr' });
    }
    res.json({ months, totals, projections: proj });
  });
});

// endpoint para export CSV/JSON das projeções
app.get('/api/projecoes/export', (req,res) => {
  const fmt = (req.query.format||'csv').toLowerCase();
  // aceitar filtros opcionais: from,to,tipo,categoria
  const now = new Date();
  const qFrom = req.query.from; const qTo = req.query.to;
  let start, end;
  if (qFrom && qTo) { start = new Date(qFrom); end = new Date(qTo); }
  else { start = new Date(now.getFullYear(), now.getMonth()-11, 1); end = new Date(now.getFullYear(), now.getMonth()+1, 0); }
  const months = [];
  const cur = new Date(start.getFullYear(), start.getMonth(), 1);
  const endMonth = new Date(end.getFullYear(), end.getMonth(), 1);
  while (cur <= endMonth) { months.push({ year: cur.getFullYear(), month: cur.getMonth()+1, key: `${cur.getFullYear()}-${String(cur.getMonth()+1).padStart(2,'0')}` }); cur.setMonth(cur.getMonth()+1); if (months.length > 36) break; }
  const startStr = start.toISOString().slice(0,10); const endStr = end.toISOString().slice(0,10);

  // montar cláusula WHERE dinâmicamente
  let where = ' WHERE date(data) BETWEEN date(?) AND date(?)';
  const params = [startStr, endStr];
  if (req.query.tipo) { where += ' AND tipo = ?'; params.push(req.query.tipo); }
  if (req.query.categoria) { where += ' AND categoria = ?'; params.push(req.query.categoria); }

  const sql = 'SELECT data, tipo, valor FROM transacoes' + where;
  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const totals = months.map(m => ({ receita:0, despesa:0 }));
    rows.forEach(r => {
      const d = new Date(r.data); const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
      const idx = months.findIndex(mm => mm.key === key);
      if (idx !== -1) {
        if (r.tipo === 'receita') totals[idx].receita += Number(r.valor);
        else if (r.tipo === 'despesa') totals[idx].despesa += Number(r.valor);
      }
    });
    const gastos = totals.map(t => Number(t.despesa));
    const algo = req.query.algorithm || req.query.algo || 'linear';
    let proj = null;
    if (algo === 'holt') {
      const hw = holtWintersForecast(gastos, 12, 3);
      if (hw) {
        proj = { mediaSimples: gastos.reduce((a,b)=>a+(isFinite(b)?b:0),0)/Math.max(1,gastos.length), mediaMovel: gastos.slice(-6).reduce((a,b)=>a+(isFinite(b)?b:0),0)/Math.max(1,Math.min(6,gastos.length)), mediana12: median(gastos), mediana6: median(gastos.slice(-6)), forecast: hw.forecast, forecastCI: hw.forecastCI, usedPoints: hw.usedPoints, se: hw.se, seasonalMul: hw.seasonalMul };
      } else {
        proj = computeProjectionsFromMonths(months, gastos, { removeOutliers: req.query.removeOutliers === '1', method: req.query.method || 'iqr' });
      }
    } else {
      proj = computeProjectionsFromMonths(months, gastos, { removeOutliers: req.query.removeOutliers === '1', method: req.query.method || 'iqr' });
    }
    if (fmt === 'json') return res.json({ months, totals, projections: proj });
    // build CSV: monthly totals then projections
    const lines = [];
    lines.push('periodo,receita,despesa');
    months.forEach((m,i)=> { lines.push(`${m.key},${totals[i].receita},${totals[i].despesa}`); });
    lines.push('');
    lines.push('projecao,valor,ci');
    proj.forecast.forEach((v,i)=> { lines.push(`+${i+1},${v},${proj.forecastCI[i]||0}`); });
    const csv = lines.join('\n');
    res.setHeader('Content-Type','text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="projecoes_${new Date().toISOString().slice(0,10)}.csv"`);
    res.send(csv);
  });
});

app.post('/api/nota', (req, res) => {
  // endpoint simples para compatibilidade com cliente; apenas retorna ok
  console.log('Recebido /api/nota:', req.body);
  res.json({ ok: true });
});

// sockets
io.on('connection', (socket) => {
  console.log('cliente conectado', socket.id);
  socket.on('disconnect', () => console.log('cliente desconectado', socket.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
