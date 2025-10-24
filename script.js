/* Updated script.js - responsive behavior and conditional rendering of line chart */
const LS_KEY = "transacoes_local_v3";
const form = document.getElementById("transacao-form");
const listaTransacoes = document.getElementById("transacoes-list");
const saldoTotalEl = document.getElementById("saldo-total");
const receitaMensalEl = document.getElementById("receita-mensal");
const despesasMensaisEl = document.getElementById("despesas-mensais");
const sideBalanceEl = document.getElementById("side-balance");

const mediaSimplesEl = document.getElementById("media-simples");
const mediaMovelEl = document.getElementById("media-movel");
const proj3mEl = document.getElementById("projecao-3m");

const linkVisao = document.getElementById("link-visao");
const linkAdicionar = document.getElementById("link-adicionar");
const secVisao = document.getElementById("visao");
const secAdicionar = document.getElementById("adicionar");
const btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
const sidebar = document.getElementById("sidebar");
const demoBannerEl = document.getElementById('demo-banner');
const saveDemoBtn = document.getElementById('save-demo');
const legendaEl = document.getElementById('legenda-pizza');
const apiKeyInputEl = document.getElementById('api-key-input');
const saveApiKeyBtn = document.getElementById('save-api-key');
let apiKey = localStorage.getItem('api_key') || '';
if (apiKeyInputEl) apiKeyInputEl.value = apiKey;
const projAlgoEl = document.getElementById('projecao-algo');
let projAlgo = localStorage.getItem('projecao_algo') || 'linear';
if (projAlgoEl) projAlgoEl.value = projAlgo;

// outlier UI controls
const outlierEnableEl = document.getElementById('outlier-enable');
const outlierMethodEl = document.getElementById('outlier-method');
const exportProjecoesBtn = document.getElementById('export-projecoes');
const projDetailsEl = document.getElementById('proj-details');
let outlierEnabled = localStorage.getItem('outlier_enabled') === 'true';
let outlierMethod = localStorage.getItem('outlier_method') || 'iqr';
if (outlierEnableEl) outlierEnableEl.checked = outlierEnabled;
if (outlierMethodEl) outlierMethodEl.value = outlierMethod;

// realtime socket (se disponível)
let socket = null;
try {
  if (typeof io !== 'undefined') {
    socket = io();
    socket.on('transacao:created', (t) => {
      try {
        // servidor enviou nova transação -> atualizar lista local e UI
        const item = { id: t.id, data: t.data, tipo: t.tipo, categoria: t.categoria, valor: Number(t.valor) };
        transacoes.push(item);
        salvarTransacoes();
        atualizarTudo();
      } catch (e) { console.warn('Erro ao processar transacao recebida via socket', e); }
    });
    socket.on('connect', () => {
      console.log('socket connected');
      updateSyncStatus('online');
      showToast('success','Conectado ao servidor');
      if (typeof syncPending === 'function') syncPending();
    });
    socket.on('disconnect', () => { updateSyncStatus('offline'); showToast('warning','Desconectado do servidor'); });
  }
} catch (e) { socket = null; }

let transacoes = [];
let chartLinha = null;
let chartPizza = null;
let isDemo = false;

// palette and deterministic color per category
const palette = ["#007bff","#28a745","#ffc107","#dc3545","#17a2b8","#6f42c1","#fd7e14","#20c997","#6610f2","#e83e8c"];
function colorForCategory(cat) {
  let h = 0;
  for (let i = 0; i < cat.length; i++) h = (h*31 + cat.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

// storage
function carregarTransacoes() {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) {
    // sem dados no localStorage -> popular demo temporariamente (não salva automaticamente)
    isDemo = true;
    const today = new Date();
    const twoMonthsAgo = new Date(today.getFullYear(), today.getMonth() - 2, 5);
    const oneMonthAgo = new Date(today.getFullYear(), today.getMonth() - 1, 12);
    transacoes = [
      { id: Date.now() - 60000, data: twoMonthsAgo.toISOString().slice(0,10), tipo: 'receita', categoria: 'Salário', valor: 4500 },
      { id: Date.now() - 50000, data: oneMonthAgo.toISOString().slice(0,10), tipo: 'despesa', categoria: 'Alimentação', valor: 620.5 },
      { id: Date.now() - 40000, data: today.toISOString().slice(0,10), tipo: 'despesa', categoria: 'Transporte', valor: 120.75 },
      { id: Date.now() - 30000, data: today.toISOString().slice(0,10), tipo: 'receita', categoria: 'Freela', valor: 800 }
    ];
    // mostrar banner de demo
    if (demoBannerEl) demoBannerEl.style.display = '';
    atualizarTudo();
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    transacoes = Array.isArray(parsed) ? parsed.map(t => ({ ...t, valor: Number(t.valor) })) : [];
  } catch (err) {
    console.warn('Falha ao parsear transacoes do localStorage, limpando chave:', err);
    localStorage.removeItem(LS_KEY);
    transacoes = [];
  }
  isDemo = false;
  if (demoBannerEl) demoBannerEl.style.display = 'none';
  // se o servidor estiver acessível, buscar dados canônicos do servidor
  const canTryServer = !!socket || (location.protocol && location.protocol.startsWith('http'));
  if (canTryServer) {
    updateSyncStatus('syncing');
    fetch('/api/transacoes', { headers: getAuthHeaders() }).then(r => { if (!r.ok) throw new Error('Falha ao buscar'); return r.json(); }).then(rows => {
      updateSyncStatus('online');
      showToast('success','Dados sincronizados com o servidor');
      if (Array.isArray(rows) && rows.length) {
        transacoes = rows.map(r => ({ id: r.id, data: r.data, tipo: r.tipo, categoria: r.categoria, valor: Number(r.valor) }));
        salvarTransacoes();
      }
      populateCategoryFilter();
      atualizarTudo();
      if (typeof syncPending === 'function') syncPending();
    }).catch(err => { console.warn('Erro ao buscar transacoes do servidor:', err); updateSyncStatus('offline'); atualizarTudo(); showToast('warning','Servidor indisponível — operando offline'); });
  } else atualizarTudo();
}

// return filtered transactions according to current filters
const currentFilters = {
  from: localStorage.getItem('filter_from') || '',
  to: localStorage.getItem('filter_to') || '',
  tipo: localStorage.getItem('filter_tipo') || 'all',
  categoria: localStorage.getItem('filter_categoria') || ''
};

function getFilteredTransacoes() {
  return transacoes.filter(t => {
    try {
      if (!t || !t.data) return false;
      const dt = t.data;
      if (currentFilters.from) { if (dt < currentFilters.from) return false; }
      if (currentFilters.to) { if (dt > currentFilters.to) return false; }
      if (currentFilters.tipo && currentFilters.tipo !== 'all') { if (t.tipo !== currentFilters.tipo) return false; }
      if (currentFilters.categoria) { if (!t.categoria || String(t.categoria).toLowerCase().indexOf(String(currentFilters.categoria).toLowerCase()) === -1) return false; }
      return true;
    } catch (e) { return false; }
  });
}

function populateCategoryFilter() {
  try {
    const sel = document.getElementById('filter-categoria');
    if (!sel) return;
    const cats = Array.from(new Set(transacoes.map(t => (t.categoria||'').trim()).filter(s=>s))).sort((a,b)=>a.localeCompare(b));
    // clear existing except first 'Todas'
    sel.innerHTML = '<option value="">Todas</option>' + cats.map(c=>`<option value="${String(c).replace(/"/g,'&quot;')}">${c}</option>`).join('');
    if (currentFilters.categoria) sel.value = currentFilters.categoria;
  } catch (e) { console.warn('populateCategoryFilter', e); }
}
function salvarTransacoes() { localStorage.setItem(LS_KEY, JSON.stringify(transacoes)); }
function zerarDados() {
  if (!confirm("Deseja realmente zerar os dados?")) return;
  localStorage.removeItem(LS_KEY);
  transacoes = [];
  atualizarTudo();
}

// add transaction
if (form) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearFieldErrors();
    const data = document.getElementById("data");
    const tipo = document.getElementById("tipo");
    const categoria = document.getElementById("categoria");
    const valorEl = document.getElementById("valor");
    const dataVal = data.value;
    const tipoVal = tipo.value;
    const categoriaVal = categoria.value.trim() || "Sem categoria";
    const valor = parseFloat(valorEl.value);
    let firstError = null;
    if (!dataVal) { showFieldError(data, 'Informe a data'); firstError = firstError || data; }
    if (!tipoVal) { showFieldError(tipo, 'Selecione o tipo'); firstError = firstError || tipo; }
    if (isNaN(valor) || valor <= 0) { showFieldError(valorEl, 'Informe um valor maior que 0'); firstError = firstError || valorEl; }
    if (firstError) { firstError.focus(); return; }

  const payload = { data: dataVal, tipo: tipoVal, categoria: categoriaVal, valor };
    // tentar enviar ao servidor; se falhar, salva localmente
    try {
    const res = await fetch('/api/transacao', { method: 'POST', headers: Object.assign(getAuthHeaders(), { 'Content-Type': 'application/json' }), body: JSON.stringify(payload) });
      if (res.ok) {
        const inserted = await res.json();
        // se não tivermos socket conectado, atualizamos a UI localmente com o que o servidor retornou
        if (!socket) {
          transacoes.push({ id: inserted.id, data: inserted.data, tipo: inserted.tipo, categoria: inserted.categoria, valor: Number(inserted.valor) });
          salvarTransacoes();
          atualizarTudo();
        }
        form.reset();
        mostrarVisao();
        return;
      }
    } catch (err) {
      console.warn('Falha ao enviar transacao ao servidor, fallback local:', err);
    }

  // fallback: salvar localmente (offline) e marcar como pendente para sync
  const clientId = 'c-' + Date.now();
  transacoes.push({ _clientId: clientId, _pending: true, id: clientId, data, tipo, categoria, valor });
  salvarTransacoes();
  atualizarTudo();
  form.reset();
  mostrarVisao();
  showToast('warning','Transação salva localmente e será sincronizada quando online');
  });
}

// toggles
if (linkVisao && linkAdicionar) {
  linkVisao.addEventListener("click", (e) => { e.preventDefault(); mostrarVisao(); });
  linkAdicionar.addEventListener("click", (e) => { e.preventDefault(); mostrarAdicionar(); });
}
function mostrarVisao() {
  secVisao.style.display = "";
  secAdicionar.style.display = "none";
  linkVisao.classList.add("active");
  linkAdicionar.classList.remove("active");
  sidebar.classList.remove("open");
  // ensure line chart renders
  atualizarGraficoLinha();
}
function mostrarAdicionar() {
  secVisao.style.display = "none";
  secAdicionar.style.display = "";
  linkVisao.classList.remove("active");
  linkAdicionar.classList.add("active");
  sidebar.classList.remove("open");
  // destroy line chart to save resources
  if (chartLinha) { chartLinha.destroy(); chartLinha = null; }
}

// responsive sidebar toggle
if (btnToggleSidebar) {
  btnToggleSidebar.addEventListener("click", () => { sidebar.classList.toggle("open"); });
}

// helpers for months
function getLastNMonthsLabels(n = 12) {
  const labels = [];
  const now = new Date();
  for (let i = n-1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    labels.push(`${d.toLocaleString('pt-BR', { month: 'short' })} ${d.getFullYear()}`);
  }
  return labels;
}
function monthKeyFromDateStr(dateStr) {
  const d = new Date(dateStr);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}

// monthly totals for last 12 months
function mensalTotals() {
  const labels = getLastNMonthsLabels(12);
  const now = new Date();
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({ year: d.getFullYear(), month: d.getMonth() + 1, key: `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}` });
  }
  const totals = months.map(m => ({ receita:0, despesa:0 }));
  const source = getFilteredTransacoes();
  source.forEach(t => {
    const k = monthKeyFromDateStr(t.data);
    const idx = months.findIndex(m => m.key === k);
    if (idx !== -1) {
      if (t.tipo === 'receita') totals[idx].receita += Number(t.valor);
      else totals[idx].despesa += Number(t.valor);
    }
  });
  return { labels, totals, months };
}
// util: median
function median(arr) {
  const a = arr.filter(v=>isFinite(v)).slice().sort((x,y)=>x-y);
  const n = a.length;
  if (n===0) return 0;
  const mid = Math.floor(n/2);
  return n%2===1 ? a[mid] : (a[mid-1]+a[mid])/2;
}

// util: IQR-based filter to remove strong outliers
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

// util: trimmed filter (remove top/bottom fraction and keep average), returns same-length array with nulls where trimmed
function trimmedFilter(arr, frac = 0.1) {
  const n = arr.length;
  if (n < 4) return arr.slice();
  const idxs = arr.map((v,i)=>({v,i})).filter(x=>isFinite(x.v)).sort((a,b)=>a.v-b.v);
  const remove = Math.floor(n * frac);
  const keep = new Set(idxs.slice(remove, Math.max(remove, idxs.length - remove)).map(x=>x.i));
  return arr.map((v,i)=> keep.has(i) ? v : null );
}

// projections: median, moving-median, outlier-robust regression with seasonal adjustment and CI
function calcProjecoes() {
  const { labels, totals, months } = mensalTotals();
  const gastos = totals.map(t => Number(t.despesa));
  const n = gastos.length;

  // mediana 12m e mediana móvel 6
  const mediana12 = median(gastos);
  const last6 = gastos.slice(-6);
  const mediana6 = median(last6.length ? last6 : gastos);

  // média simples e média móvel (mantemos para compatibilidade)
  const soma = gastos.reduce((a,b)=>a+b,0);
  const mediaSimples = (n ? soma / n : 0);
  const mediaMovel = (last6.length ? last6.reduce((a,b)=>a+b,0)/last6.length : mediaSimples);

  // outlier-aware series: mark outliers as null (based on selected method)
  let cleaned;
  if (outlierEnabled) {
    cleaned = (outlierMethod === 'trim') ? trimmedFilter(gastos, 0.10) : iqrFilter(gastos);
  } else cleaned = gastos.slice();
  // For regression we need numeric points: build arrays xi, yi only for non-null
  const xs = [];
  const ys = [];
  for (let i=0;i<n;i++) {
    if (cleaned[i] === null || !isFinite(cleaned[i])) continue;
    xs.push(i);
    ys.push(cleaned[i]);
  }

  // seasonal indices by calendar month (1..12) computed as average of values observed in that month
  const seasonalSums = Array(12).fill(0);
  const seasonalCount = Array(12).fill(0);
  for (let i=0;i<n;i++) {
    const m = months[i].month - 1; // 0-based
    if (isFinite(gastos[i])) { seasonalSums[m] += gastos[i]; seasonalCount[m] += 1; }
  }
  const seasonalIdx = seasonalSums.map((s,i)=> seasonalCount[i] ? (s/seasonalCount[i]) : null);
  const overallMeanSeason = seasonalSums.reduce((a,b)=>a+b,0) / Math.max(1, seasonalCount.reduce((a,b)=>a+b,0));
  // normalize seasonal indices to multipliers around 1
  const seasonalMul = seasonalIdx.map(s => (s === null ? 1 : (overallMeanSeason ? s / overallMeanSeason : 1)));

  // deseasonalize: yi' = yi / seasonalMul[month]
  const xs_ds = [];
  const ys_ds = [];
  for (let i=0;i<n;i++) {
    const m = months[i].month - 1;
    const mul = seasonalMul[m] || 1;
    if (!isFinite(gastos[i])) continue;
    xs_ds.push(i);
    ys_ds.push(gastos[i] / mul);
  }

  // linear regression on deseasonalized series
  let a=0, b=0; // y = a + b*x
  let se = 0;
  if (ys_ds.length >= 2) {
    const nn = ys_ds.length;
    const meanX = xs_ds.reduce((s,x)=>s+x,0)/nn;
    const meanY = ys_ds.reduce((s,y)=>s+y,0)/nn;
    let num=0, den=0;
    for (let i=0;i<nn;i++){ num += (xs_ds[i]-meanX)*(ys_ds[i]-meanY); den += (xs_ds[i]-meanX)*(xs_ds[i]-meanX); }
    b = den === 0 ? 0 : num/den;
    a = meanY - b*meanX;
    // residual standard error
    let ssr = 0;
    for (let i=0;i<nn;i++){ const pred = a + b*xs_ds[i]; const r = ys_ds[i] - pred; ssr += r*r; }
    const dof = Math.max(1, nn - 2);
    se = Math.sqrt(ssr / dof);
  }

  // forecast next 3 months: predict deseasonalized then reapply seasonal multiplier
  const forecast = [];
  const forecastCI = [];
  for (let f=1; f<=3; f++) {
    const xpred = n - 1 + f;
    let yds = a + b * xpred;
    if (!isFinite(yds)) yds = mediaSimples;
    // month of forecast
    const futureDate = new Date(); futureDate.setMonth(futureDate.getMonth() + f);
    const m = futureDate.getMonth();
    const mul = seasonalMul[m] || 1;
    const yfinal = Math.max(0, yds * mul);
    forecast.push(yfinal);
    // approximate 95% CI using residual std error
    let ci = 0;
    if (se > 0 && ys_ds.length >= 2) {
      const nn = ys_ds.length;
      const meanX = xs_ds.reduce((s,x)=>s+x,0)/nn;
      const sxx = xs_ds.reduce((s,x)=>s + Math.pow(x-meanX,2),0);
      const se_pred = se * Math.sqrt(1 + 1/nn + (Math.pow(xpred - meanX,2) / Math.max(1,sxx)));
      ci = 1.96 * se_pred * (mul || 1);
    }
    forecastCI.push(ci);
  }

  // additional diagnostics
  const usedPoints = ys_ds.length;
  return { mediaSimples, mediaMovel, mediana12, mediana6, forecast, forecastCI, usedPoints, se, seasonalMul };
}

// charts
function atualizarGraficoLinha() {
  if (!secVisao || secVisao.style.display === 'none') return;
  const el = document.getElementById("graficoLinha");
  if (!el) return;
  const ctx = el.getContext && el.getContext("2d");
  if (!ctx) return;
  const { labels, totals } = mensalTotals();
  const receitas = totals.map(t => Number(t.receita));
  const despesas = totals.map(t => Number(t.despesa));
  if (chartLinha) chartLinha.destroy();
  chartLinha = new Chart(ctx, {
    type: 'line',
    data: { labels, datasets: [
      { label:'Receitas', data:receitas, borderColor:'#28a745', backgroundColor:'rgba(40,167,69,0.06)', fill:true, tension:0.3 },
      { label:'Despesas', data:despesas, borderColor:'#dc3545', backgroundColor:'rgba(220,53,69,0.06)', fill:true, tension:0.3 }
    ] },
    options:{ responsive:true, maintainAspectRatio:false, plugins:{legend:{position:'bottom'}} }
  });
}

function atualizarGraficoPizza() {
  const el = document.getElementById("graficoPizza");
  if (!el) return;
  const ctx = el.getContext && el.getContext("2d");
  if (!ctx) return;

  // agrega transações por tipo
  let totalReceitas = 0;
  let totalDespesas = 0;
  const source = getFilteredTransacoes();
  source.forEach(t => {
    if (t.tipo === 'receita') totalReceitas += Number(t.valor);
    else if (t.tipo === 'despesa') totalDespesas += Number(t.valor);
  });

  const total = totalReceitas + totalDespesas;
  const hasData = total > 0;

  const labels = hasData ? ['Receitas', 'Despesas'] : ['Sem transações'];
  const dataValues = hasData ? [totalReceitas, totalDespesas] : [1];
  const bgColors = hasData ? ['#28a745', '#dc3545'] : ['#e9ecef'];

  if (chartPizza) chartPizza.destroy();
  chartPizza = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{ data: dataValues, backgroundColor: bgColors, borderColor: '#ffffff', borderWidth: 1 }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '40%',
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12, padding: 12 } },
        tooltip: {
          callbacks: {
            label: (context) => {
              if (!hasData) return context.label || 'Sem transações';
              const idx = context.dataIndex;
              const value = context.dataset.data[idx];
              const pct = ((value / total) * 100).toFixed(1);
              const label = idx === 0 ? 'Receitas' : 'Despesas';
              return `${label}: ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value)} (${pct}%)`;
            }
          }
        }
      }
    }
  });
  // render accessible legend next to the chart
  try {
    const legendLabels = hasData ? ['Receitas', 'Despesas'] : ['Sem transações'];
    const legendValues = hasData ? [totalReceitas, totalDespesas] : [0];
    if (typeof renderLegend === 'function') renderLegend(legendLabels, legendValues, bgColors);
  } catch (e) { console.warn('Erro ao renderizar legenda:', e); }
}

function renderLegend(labels, values, colors) {
  if (!legendaEl) return;
  legendaEl.innerHTML = '';
  const fmt = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  const total = values.reduce((s,v)=>s+v,0);
  labels.forEach((lbl, i) => {
    const val = values[i] || 0;
    const pct = total>0 ? ((val/total)*100).toFixed(1) : '0.0';
    const item = document.createElement('div');
    item.className = 'legend-item';
    const sw = document.createElement('span'); sw.className='legend-swatch'; sw.style.background = colors[i] || '#e9ecef';
    const labelSpan = document.createElement('span'); labelSpan.className='legend-label'; labelSpan.textContent = lbl;
    const valueSpan = document.createElement('span'); valueSpan.className='legend-value'; valueSpan.textContent = ` ${fmt.format(val)} (${pct}%)`;
    item.appendChild(sw); item.appendChild(labelSpan); item.appendChild(valueSpan);
    legendaEl.appendChild(item);
  });
}

// list and values
function atualizarListaEValores() {
  if (!listaTransacoes) return;
  listaTransacoes.innerHTML = "";
  const fmt = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  const source = getFilteredTransacoes();
  const sorted = source.slice().sort((a,b)=>{ const da=new Date(a.data), db=new Date(b.data); if(db-da!==0) return db-da; return b.id - a.id; });
  sorted.forEach(t => {
    const li = document.createElement("li");
    li.className = 'mov-item';
    const rightColor = t.tipo==='receita' ? '#28a745' : '#dc3545';
    const pendingHtml = t._pending ? `<span class="pending-badge" aria-hidden="true">⏳ Pendente</span>` : '';
    li.innerHTML = `<div class="mov-left"><strong>${t.categoria}</strong><div class="muted">${t.data} • ${t.tipo}</div></div><div class="mov-right" style="color:${rightColor}">${fmt.format(t.valor)} ${pendingHtml}</div>`;
    if (t._pending) li.setAttribute('aria-label', `${t.categoria} • ${t.data} • Pendente`);
    listaTransacoes.appendChild(li);
  });
  const now = new Date();
  let saldo=0, receita=0, despesa=0;
  transacoes.forEach(t=>{ if(t.tipo==='receita') saldo+=Number(t.valor); else saldo-=Number(t.valor); const dt=new Date(t.data); if(dt.getFullYear()===now.getFullYear() && dt.getMonth()===now.getMonth()){ if(t.tipo==='receita') receita+=Number(t.valor); else despesa+=Number(t.valor); } });
  const fmtCur = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  if (saldoTotalEl) saldoTotalEl.textContent = fmtCur.format(saldo);
  if (receitaMensalEl) receitaMensalEl.textContent = fmtCur.format(receita);
  if (despesasMensaisEl) despesasMensaisEl.textContent = fmtCur.format(despesa);
  if (sideBalanceEl) sideBalanceEl.textContent = fmtCur.format(saldo);
}

// projections
function atualizarProjecoes() {
  const { mediaSimples, mediaMovel, mediana12, mediana6, forecast, forecastCI, usedPoints, se, seasonalMul } = calcProjecoes();
  const fmt = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
  if (mediaSimplesEl) mediaSimplesEl.innerHTML = `Média 12m: <strong>${fmt.format(mediaSimples)}</strong>`;
  if (mediaMovelEl) mediaMovelEl.innerHTML = `Média móvel 6m: <strong>${fmt.format(mediaMovel)}</strong>`;
  // show medians separately in a small line
  if (mediaSimplesEl) mediaSimplesEl.innerHTML += `<div class="small">Mediana 12m: <strong>${fmt.format(mediana12)}</strong></div>`;
  if (mediaMovelEl) mediaMovelEl.innerHTML += `<div class="small">Mediana móvel 6m: <strong>${fmt.format(mediana6)}</strong></div>`;

  if (proj3mEl) {
    proj3mEl.innerHTML = `<div>Projeção 3 meses (valores &nbsp; — &nbsp; 95% CI)</div>` + forecast.map((v,i)=>{
      const ci = (forecastCI && forecastCI[i]) ? forecastCI[i] : 0;
      const low = Math.max(0, v - ci);
      const high = v + ci;
      return `<div class="proj-row">+${i+1}: ${fmt.format(v)} <small style="color:#666">(±${fmt.format(ci)})</small> <div style="color:#888;font-size:0.9em">[${fmt.format(low)} — ${fmt.format(high)}]</div></div>`;
    }).join('');
    // attach details payload to proj3mEl for click handler
    proj3mEl.dataset.details = JSON.stringify({ usedPoints, se, seasonalMul: seasonalMul || [] });
  }
}

// clickable projections: show technical details
if (projDetailsEl && proj3mEl) {
  function populateProjDetails() {
    try {
      const raw = proj3mEl.dataset.details;
      if (!raw) { projDetailsEl.innerHTML = '<div class="small">Sem detalhes disponíveis.</div>'; return; }
      const d = JSON.parse(raw);
      const fmt = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
      const html = `
        <div>Número de pontos usados na regressão: <strong>${d.usedPoints}</strong></div>
        <div>Erro padrão dos resíduos (s.e.): <strong>${d.se ? d.se.toFixed(2) : '—'}</strong></div>
        <div class="small">Força/índice sazonal (multiplicadores por mês):</div>
        <div class="small">${(d.seasonalMul||[]).map((m,i)=>`M${i+1}:${(m||1).toFixed(2)}`).join(' • ')}</div>
      `;
      projDetailsEl.innerHTML = html;
    } catch (e) { projDetailsEl.innerHTML = '<div class="small">Erro ao carregar detalhes.</div>'; }
  }
  proj3mEl.addEventListener('click', () => {
    if (projDetailsEl.style.display === 'none' || !projDetailsEl.style.display) { populateProjDetails(); projDetailsEl.style.display = ''; proj3mEl.setAttribute('aria-pressed','true'); }
    else { projDetailsEl.style.display = 'none'; proj3mEl.setAttribute('aria-pressed','false'); }
  });
  proj3mEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); proj3mEl.click(); } });
}

// handle outlier controls
if (outlierEnableEl) {
  outlierEnableEl.addEventListener('change', () => { outlierEnabled = !!outlierEnableEl.checked; localStorage.setItem('outlier_enabled', outlierEnabled); atualizarTudo(); });
}
if (outlierMethodEl) {
  outlierMethodEl.addEventListener('change', () => { outlierMethod = outlierMethodEl.value || 'iqr'; localStorage.setItem('outlier_method', outlierMethod); atualizarTudo(); });
}

// export projections via server endpoint (CSV) or fallback to client JSON
if (exportProjecoesBtn) exportProjecoesBtn.addEventListener('click', async () => {
  try {
    // prefer server-side CSV and include current prefs
    const algo = (projAlgoEl && projAlgoEl.value) ? projAlgoEl.value : (projAlgo || 'linear');
    const removeOut = outlierEnabled ? '1' : '0';
    const outMethod = outlierMethod || 'iqr';
    const url = `/api/projecoes/export?format=csv&removeOutliers=${removeOut}&method=${encodeURIComponent(outMethod)}&algorithm=${encodeURIComponent(algo)}`;
    const res = await fetch(url, { headers: getAuthHeaders() });
    if (res.ok) {
      const blob = await res.blob();
      const a = document.createElement('a');
      const urlObj = URL.createObjectURL(blob);
      a.href = urlObj; a.download = `projecoes_${new Date().toISOString().slice(0,10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(urlObj);
      return;
    }
  } catch (e) { /* fallback to client */ }
  // fallback: build client-side CSV from last computation
  try {
    const proj = calcProjecoes();
    const hdr = ['periodo','previsao','ci'];
    const rows = proj.forecast.map((v,i)=> [ `+${i+1}`, v.toFixed(2), (proj.forecastCI && proj.forecastCI[i]) ? proj.forecastCI[i].toFixed(2) : '' ].join(','));
    const csv = [hdr.join(',')].concat(rows).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `projecoes_${new Date().toISOString().slice(0,10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  } catch (e) { alert('Falha ao exportar projeções: '+e.message); }
});

// Compare methods modal
const compareBtn = document.getElementById('compare-methods');
const compareModal = document.getElementById('compare-modal');
const compareBody = document.getElementById('compare-body');
const closeCompare = document.getElementById('close-compare');
if (compareBtn && compareModal) {
  compareBtn.addEventListener('click', async () => {
    try {
      compareModal.style.display = '';
      compareModal.setAttribute('aria-hidden','false');
      compareBody.innerHTML = 'Carregando comparativo...';
      const removeOut = outlierEnabled ? '1' : '0';
      const outMethod = outlierMethod || 'iqr';
      const urlLinear = `/api/projecoes?removeOutliers=${removeOut}&method=${encodeURIComponent(outMethod)}&algorithm=linear`;
      const urlHolt = `/api/projecoes?removeOutliers=${removeOut}&method=${encodeURIComponent(outMethod)}&algorithm=holt`;
      const [resL, resH] = await Promise.all([fetch(urlLinear, { headers: getAuthHeaders() }), fetch(urlHolt, { headers: getAuthHeaders() })]);
      const jsonL = resL.ok ? await resL.json().catch(()=>null) : null;
      const jsonH = resH.ok ? await resH.json().catch(()=>null) : null;
      let html = '<div style="display:flex;gap:12px;flex-direction:column">';
      html += '<div style="font-weight:600">Linear (padrão)</div>';
      if (jsonL && jsonL.projections) {
        html += `<div>Previsões: ${jsonL.projections.forecast.map((v,i)=>`+${i+1}: ${Number(v).toFixed(2)} (±${Number(jsonL.projections.forecastCI[i]||0).toFixed(2)})`).join(' • ')}</div>`;
        html += `<div class="small">Pontos usados: ${jsonL.projections.usedPoints} • s.e.: ${jsonL.projections.se?jsonL.projections.se.toFixed(2):'—'}</div>`;
      } else html += '<div class="small">Não foi possível obter projeção linear no servidor.</div>';
      html += '<hr />';
      html += '<div style="font-weight:600">Holt-Winters</div>';
      if (jsonH && jsonH.projections) {
        html += `<div>Previsões: ${jsonH.projections.forecast.map((v,i)=>`+${i+1}: ${Number(v).toFixed(2)} (±${Number(jsonH.projections.forecastCI[i]||0).toFixed(2)})`).join(' • ')}</div>`;
        html += `<div class="small">Pontos usados: ${jsonH.projections.usedPoints} • s.e.: ${jsonH.projections.se?jsonH.projections.se.toFixed(2):'—'}</div>`;
      } else html += '<div class="small">Não foi possível obter projeção Holt do servidor.</div>';
      html += '</div>';
      compareBody.innerHTML = html;
    } catch (e) { compareBody.innerHTML = '<div class="small">Erro ao comparar: '+(e.message||e)+'</div>'; }
  });
  if (closeCompare) closeCompare.addEventListener('click', () => { compareModal.style.display='none'; compareModal.setAttribute('aria-hidden','true'); });
}

// update all
function atualizarTudo() {
  atualizarListaEValores();
  atualizarGraficoPizza();
  if (!secVisao || secVisao.style.display === 'none') {
    if (chartLinha) { chartLinha.destroy(); chartLinha = null; }
  } else atualizarGraficoLinha();
  atualizarProjecoes();
}

// debounce util
function debounce(fn, wait) {
  let t = null;
  return function(...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), wait);
  };
}

// redimensionar charts com debounce
const handleResize = debounce(() => {
  try {
    if (chartLinha) chartLinha.resize();
    if (chartPizza) chartPizza.resize();
  } catch (e) { /* ignore */ }
}, 180);
window.addEventListener('resize', handleResize);

// helper: headers com api key
function getAuthHeaders() {
  const h = { 'Content-Type': 'application/json' };
  const key = localStorage.getItem('api_key') || apiKey;
  if (key) h['x-api-key'] = key;
  return h;
}

// minimal toast implementation
function showToast(type, message, ttl = 4500) {
  try {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div'); el.className = `toast ${type||'info'}`;
    const msg = document.createElement('div'); msg.className = 'toast-msg'; msg.textContent = message;
    const dis = document.createElement('div'); dis.className = 'toast-dismiss'; dis.innerHTML = '✕'; dis.setAttribute('role','button'); dis.tabIndex = 0;
    dis.addEventListener('click', ()=>{ el.remove(); });
    el.appendChild(msg); el.appendChild(dis);
    container.appendChild(el);
    setTimeout(()=>{ try{ el.remove(); }catch(e){} }, ttl);
  } catch (e) { console.warn('Toast error', e); }
}

// update sync indicator in sidebar
function updateSyncStatus(state) {
  const el = document.getElementById('sync-indicator');
  if (!el) return;
  el.classList.remove('online','offline','syncing');
  if (state === 'online') { el.textContent = 'Online'; el.classList.add('online'); el.title = 'Conectado ao servidor'; }
  else if (state === 'syncing') { el.textContent = 'Sincronizando...'; el.classList.add('syncing'); el.title = 'Sincronizando com servidor'; }
  else { el.textContent = 'Offline'; el.classList.add('offline'); el.title = 'Conectividade ausente'; }
}

// form field error helpers
function showFieldError(el, msg) {
  try {
    if (!el) return;
    clearFieldError(el);
    const div = document.createElement('div'); div.className = 'field-error'; div.textContent = msg;
    el.insertAdjacentElement('afterend', div);
  } catch (e) { console.warn('showFieldError', e); }
}
function clearFieldError(el) { if (!el) return; const next = el.nextElementSibling; if (next && next.classList && next.classList.contains('field-error')) next.remove(); }
function clearFieldErrors() { ['data','tipo','categoria','valor'].forEach(id=>{ const el=document.getElementById(id); if(el) clearFieldError(el); }); }


// sincronizar pendentes locais com o servidor
async function syncPending() {
  try {
    const pending = transacoes.filter(t => t._pending || (t._clientId && String(t.id).startsWith('c-')));
    if (!pending.length) return;
    updateSyncStatus('syncing');
    const items = pending.map(t => ({ _clientId: t._clientId || null, data: t.data, tipo: t.tipo, categoria: t.categoria, valor: t.valor }));
    const res = await fetch('/api/transacoes/sync', { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify({ items }) });
    if (!res.ok) {
      const txt = await res.text().catch(()=>null);
      showToast('error','Falha na sincronização: '+(txt||res.statusText));
      updateSyncStatus('offline');
      console.warn('Sync failed', txt);
      return;
    }
    const payload = await res.json().catch(() => null);
    // contar resultados e aplicar mapeamento retornado para atualizar ids temporários
    let inserted = 0, existing = 0, errors = 0;
    if (payload && Array.isArray(payload.results)) {
      for (const r of payload.results) {
        try {
          if (!r) continue;
          if (r.status === 'inserted') inserted++;
          else if (r.status === 'existing') existing++;
          else if (r.status === 'error') errors++;
          const cid = r.clientId || r.clientID || null;
          if (!cid) continue;
          const idx = transacoes.findIndex(t => String(t._clientId) === String(cid) || String(t.id) === String(cid));
          if (idx === -1) continue;
          if (r.status === 'existing' || r.status === 'inserted') {
            const rec = r.data;
            transacoes[idx] = { id: rec.id, data: rec.data, tipo: rec.tipo, categoria: rec.categoria, valor: Number(rec.valor) };
          } else if (r.status === 'error') {
            console.warn('Erro ao sincronizar item (servidor):', r.error || r);
          }
        } catch (e) { console.warn('Erro ao aplicar mapeamento de sync:', e); }
      }
      salvarTransacoes();
    }
    // mostrar resumo
    showToast('success', `Sincronização completa — inseridos: ${inserted}, existentes: ${existing}, erros: ${errors}`);
    // após aplicar mapeamento, obter lista canônica do servidor para garantir consistência
    try {
      const rows = await fetch('/api/transacoes', { headers: getAuthHeaders() }).then(r=>r.json());
      if (Array.isArray(rows)) {
        transacoes = rows.map(r=>({ id: r.id, data: r.data, tipo: r.tipo, categoria: r.categoria, valor: Number(r.valor) }));
        salvarTransacoes();
        atualizarTudo();
      }
      updateSyncStatus('online');
    } catch (e) { console.warn('Falha ao obter lista canônica após sync:', e); updateSyncStatus('offline'); }
  } catch (e) { console.warn('Erro syncPending:', e); showToast('error','Erro na sincronização: '+(e.message||e)); updateSyncStatus('offline'); }
}

// salvar/mostrar chave API
if (saveApiKeyBtn) saveApiKeyBtn.addEventListener('click', () => {
  const v = apiKeyInputEl ? apiKeyInputEl.value.trim() : '';
  if (!v) { alert('Informe uma chave válida'); return; }
  apiKey = v;
  localStorage.setItem('api_key', apiKey);
  alert('Chave salva.');
});

// save projection algorithm preference
if (projAlgoEl) projAlgoEl.addEventListener('change', () => { projAlgo = projAlgoEl.value || 'linear'; localStorage.setItem('projecao_algo', projAlgo); });

// export CSV (usa servidor se disponível, senão local)
async function exportCSV() {
  try {
    let rows = [];
    // tentar obter do servidor
    try { rows = await fetch('/api/transacoes', { headers: getAuthHeaders() }).then(r=>r.json()); } catch (_) { rows = transacoes.slice(); }
    if (!rows || !rows.length) { alert('Sem transações para exportar'); return; }
    const hdr = ['id','data','tipo','categoria','valor'];
    const csv = [hdr.join(',')].concat(rows.map(r => `${r.id},${r.data},${r.tipo},"${String(r.categoria).replace(/"/g,'""')}",${Number(r.valor)}`)).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `transacoes_${new Date().toISOString().slice(0,10)}.csv`; document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  } catch (e) { alert('Erro ao exportar CSV: '+e.message); }
}

const exportBtn = document.getElementById('export-csv');
if (exportBtn) exportBtn.addEventListener('click', exportCSV);

// events
const btnZerarEl = document.getElementById("btn-zerar");
if (btnZerarEl) btnZerarEl.addEventListener("click", zerarDados);
if (saveDemoBtn) {
  saveDemoBtn.addEventListener('click', () => {
    // salva as transacoes atuais (demo) no localStorage
    salvarTransacoes();
    isDemo = false;
    if (demoBannerEl) demoBannerEl.style.display = 'none';
    alert('Dados de demonstração salvos.');
  });
}

// QR scanner (html5-qrcode)
let html5QrCode = null;
const qrOutputEl = document.getElementById("qr-text");
const startScanBtn = document.getElementById("start-scan");
const stopScanBtn = document.getElementById("stop-scan");
const sendQrBtn = document.getElementById("send-qr");
function onScanSuccess(qrMessage) { if(qrOutputEl) qrOutputEl.innerText = qrMessage; if (html5QrCode) html5QrCode.pause(true); }
function onScanError(err) {}
if (startScanBtn) startScanBtn.addEventListener("click", async () => {
  if (!html5QrCode) html5QrCode = new Html5Qrcode("reader");
  try { await html5QrCode.start({ facingMode: "environment" }, { fps: 10, qrbox: {width:250, height:250} }, onScanSuccess, onScanError); } catch(err){ alert("Não foi possível iniciar a câmera: "+err); }
});
if (stopScanBtn) stopScanBtn.addEventListener("click", async () => { if(html5QrCode) { try{ await html5QrCode.stop(); html5QrCode.clear(); }catch(e){} } });
if (sendQrBtn) sendQrBtn.addEventListener("click", async () => {
  const txt = qrOutputEl ? qrOutputEl.innerText : '';
  if (!txt || txt === '—') { alert('Nenhum QR lido'); return; }
  try {
  const res = await fetch('/api/nota', { method:'POST', headers: Object.assign(getAuthHeaders(), {'Content-Type':'application/json'}), body: JSON.stringify({ raw: txt }) });
    if (!res.ok) throw new Error(await res.text());
    alert('Enviado com sucesso.');
  } catch(e) { alert('Falha ao enviar para API: ' + e.message); }
});

// init
carregarTransacoes();

// wire filter controls
const applyFiltersBtn = document.getElementById('apply-filters');
const clearFiltersBtn = document.getElementById('clear-filters');
const filterFromEl = document.getElementById('filter-from');
const filterToEl = document.getElementById('filter-to');
const filterTipoEl = document.getElementById('filter-tipo');
const filterCategoriaEl = document.getElementById('filter-categoria');

// initialize filter inputs from currentFilters
if (filterFromEl) filterFromEl.value = currentFilters.from;
if (filterToEl) filterToEl.value = currentFilters.to;
if (filterTipoEl) filterTipoEl.value = currentFilters.tipo || 'all';
if (filterCategoriaEl) filterCategoriaEl.value = currentFilters.categoria || '';

if (applyFiltersBtn) applyFiltersBtn.addEventListener('click', () => {
  try {
    currentFilters.from = filterFromEl ? filterFromEl.value : '';
    currentFilters.to = filterToEl ? filterToEl.value : '';
    currentFilters.tipo = filterTipoEl ? filterTipoEl.value : 'all';
    currentFilters.categoria = filterCategoriaEl ? filterCategoriaEl.value : '';
    localStorage.setItem('filter_from', currentFilters.from);
    localStorage.setItem('filter_to', currentFilters.to);
    localStorage.setItem('filter_tipo', currentFilters.tipo);
    localStorage.setItem('filter_categoria', currentFilters.categoria);
    atualizarTudo();
    showToast('info','Filtros aplicados');
  } catch (e) { console.warn('applyFilters', e); }
});
if (clearFiltersBtn) clearFiltersBtn.addEventListener('click', () => {
  try {
    currentFilters.from = '';
    currentFilters.to = '';
    currentFilters.tipo = 'all';
    currentFilters.categoria = '';
    localStorage.removeItem('filter_from');
    localStorage.removeItem('filter_to');
    localStorage.removeItem('filter_tipo');
    localStorage.removeItem('filter_categoria');
    if (filterFromEl) filterFromEl.value = '';
    if (filterToEl) filterToEl.value = '';
    if (filterTipoEl) filterTipoEl.value = 'all';
    if (filterCategoriaEl) filterCategoriaEl.value = '';
    atualizarTudo();
    showToast('info','Filtros limpos');
  } catch (e) { console.warn('clearFilters', e); }
});
