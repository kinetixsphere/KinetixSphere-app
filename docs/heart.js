/* Health-break heart for the phone: fills over the time you set; full = time for a break; a break empties it. */
(function () {
  'use strict';
/* ---------- liquid heart: fills over the time you set; full = time for a break; a break empties it ---------- */
  var KEY = 'ks.break.m2', st;
  try { st = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem('ks.break.m1') || '{}'); } catch (e) { st = {}; }
  st = Object.assign({ interval: 45, breakMin: 5, elapsed: 0, breakUntil: 0, breakLen: 300000, breakFrom: 0, snooze: 0, notified: false, lastRemind: 0, lastTick: 0 }, st);
  var lastInput = Date.now(), lastSave = 0, open = false;
  var HEART = 'M16 27.5C16 27.5 2 19.4 2 9.9 2 5.5 5.4 2.5 9.2 2.5c2.6 0 5 1.4 6.8 4.1 1.8-2.7 4.2-4.1 6.8-4.1 3.8 0 7.2 3 7.2 7.4 0 9.5-14 17.6-14 17.6z';
  var WAVE = 'M0 3 Q8 0 16 3 T32 3 T48 3 T64 3 V40 H0Z';
  var btn, pop, toast, lvl, bar, pTitle, pText;
  function build() {
    btn = document.createElement('button'); btn.id = 'ks-heart'; btn.type = 'button'; btn.setAttribute('aria-label', 'Health break reminder');
    btn.innerHTML = '<svg viewBox="0 0 32 29"><defs><clipPath id="ks-clip"><path d="' + HEART + '"/></clipPath><linearGradient id="ks-grad" x1="0" y1="0" x2="0" y2="1"><stop class="liquid-a" offset="0" stop-color="#fb7185"/><stop class="liquid-b" offset="1" stop-color="#e11d48"/></linearGradient></defs>' +
      '<path class="outline" d="' + HEART + '" fill="#fff1f3"/><g clip-path="url(#ks-clip)"><g class="lvl" style="transform:translateY(29px)"><g class="w2"><path d="' + WAVE + '" fill="url(#ks-grad)"/></g><g class="w1"><path d="' + WAVE + '" fill="url(#ks-grad)" transform="translate(0,1.5)"/></g></g></g>' +
      '<path d="' + HEART + '" fill="none" stroke="#e11d48" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="badge">!</span>';
    pop = document.createElement('div'); pop.id = 'ks-pop';
    pop.innerHTML = '<h4 id="ks-pt">Health break</h4><p id="ks-px"></p><div class="bar"><i></i></div><div class="row"><button class="pri" data-a="break">Take a break now</button><button data-a="snooze">Snooze 10 min</button></div>' +
      '<select data-a="interval" aria-label="Remind me every"><option value="20">Remind every 20 min</option><option value="30">Remind every 30 min</option><option value="45">Remind every 45 min</option><option value="60">Remind every 60 min</option><option value="90">Remind every 90 min</option></select>' +
      '<select data-a="breakmin" aria-label="Break length"><option value="5">Break length: 5 min</option><option value="10">Break length: 10 min</option><option value="15">Break length: 15 min</option></select>';
    toast = document.createElement('div'); toast.id = 'ks-toast';
    document.body.appendChild(btn); document.body.appendChild(pop); document.body.appendChild(toast);
    lvl = btn.querySelector('.lvl'); bar = pop.querySelector('.bar i'); pTitle = pop.querySelector('#ks-pt'); pText = pop.querySelector('#ks-px');
    pop.querySelector('[data-a=interval]').value = String(st.interval); pop.querySelector('[data-a=breakmin]').value = String(st.breakMin);
    btn.addEventListener('click', function () { open = !open; pop.classList.toggle('open', open); toast.classList.remove('show'); render(); });
    toast.addEventListener('click', function () { toast.classList.remove('show'); open = true; pop.classList.add('open'); render(); });
    document.addEventListener('pointerdown', function (e) { if (open && !pop.contains(e.target) && !btn.contains(e.target)) { open = false; pop.classList.remove('open'); } });
    pop.addEventListener('click', function (e) {
      var a = e.target.getAttribute && e.target.getAttribute('data-a'), now = Date.now();
      if (a === 'break') { st.breakFrom = Math.min(1, st.elapsed / (st.interval * 60)); st.breakLen = st.breakMin * 60000; st.breakUntil = now + st.breakLen; st.notified = false; st.lastRemind = 0; toast.classList.remove('show'); say('Enjoy your break. Stand up, stretch, look away from the screen, drink some water.', 9000); }
      if (a === 'end') { st.breakUntil = 0; st.elapsed = 0; st.notified = false; st.lastRemind = 0; }
      if (a === 'snooze') { st.elapsed = Math.max(0, st.interval * 60 - 600); st.notified = false; st.lastRemind = 0; toast.classList.remove('show'); }
      save(true); render();
    });
    pop.addEventListener('change', function (e) {
      var a = e.target.getAttribute('data-a'); if (a === 'interval') { st.interval = +e.target.value || 45; st.notified = false; } if (a === 'breakmin') st.breakMin = +e.target.value || 5;
      save(true); render();
    });
  }
  function say(t, ms) { toast.textContent = t; toast.classList.add('show'); clearTimeout(say.t); say.t = setTimeout(function () { toast.classList.remove('show'); }, ms || 9000); }
  function save(force) { var n = Date.now(); if (force || n - lastSave > 10000) { lastSave = n; try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* storage full or off */ } } }
  function onLogin() { return !document.querySelector('.nav'); }
  function render() {
    var show = !onLogin(); btn.classList.toggle('on', show); if (!show) { pop.classList.remove('open'); return; }
    try { if (!localStorage.getItem('ks.heart.intro')) { localStorage.setItem('ks.heart.intro', '1'); say('New: the heart fills as time passes. When it is full, take a short break.', 12000); } } catch (e) { /* storage off */ }
    var now = Date.now(), resting = st.breakUntil > now, total = st.interval * 60;
    var p = resting ? st.breakFrom * ((st.breakUntil - now) / st.breakLen) : Math.min(1, st.elapsed / total);
    lvl.style.transform = 'translateY(' + (29 - p * 29).toFixed(2) + 'px)';
    btn.classList.toggle('full', !resting && p >= 1); btn.classList.toggle('rest', resting);
    bar.style.width = Math.round(p * 100) + '%';
    var pri = pop.querySelector('.pri'), snz = pop.querySelector('[data-a=snooze]'); pri.textContent = resting ? 'End break now' : 'Take a break now'; pri.setAttribute('data-a', resting ? 'end' : 'break'); snz.style.display = resting ? 'none' : '';
    var left = Math.max(0, Math.ceil((total - st.elapsed) / 60)), m = Math.floor(st.elapsed / 60);
    if (resting) { var s = Math.ceil((st.breakUntil - now) / 1000); pTitle.textContent = 'On a break'; pText.textContent = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2) + ' left. The heart empties while you rest your eyes and stretch.'; }
    else if (p >= 1) { pTitle.textContent = 'Time for a break'; pText.textContent = 'It has been ' + m + ' minutes. A short break protects your eyes, back and mind. The heart empties when you take it.'; }
    else { pTitle.textContent = 'Health break'; pText.textContent = m + ' of ' + st.interval + ' min. The heart fills as time passes; when it is full, take a break (about ' + left + ' min to go).'; }
    btn.title = resting ? 'On a break' : p >= 1 ? 'Time for a break' : 'Break reminder: ' + Math.round(p * 100) + '%';
  }
  function remind() {
    try { if (navigator.vibrate) navigator.vibrate([120, 80, 120]); } catch (e) { /* no vibration */ }
    say('Time for a break! Stand up, stretch, rest your eyes and drink water.', 30000);
    try { if (window.Notification) new Notification('KinetixSphere', { body: 'Time for a short health break.' }); } catch (e) { /* notifications off */ }
  }
  function tick() {
    var now = Date.now(), dt = st.lastTick ? now - st.lastTick : 1000, idle = now - lastInput; st.lastTick = now;
    if (st.breakUntil) {
      if (st.breakUntil <= now) { st.breakUntil = 0; st.elapsed = 0; st.notified = false; st.lastRemind = 0; if (!onLogin()) say('Welcome back. The heart is empty again and starts filling.', 9000); save(true); }
    } else if (dt > 15 * 60000 || idle > 15 * 60000) {                  // away for 15 minutes (or the PC slept): that was a break
      if (st.elapsed) { st.elapsed = 0; st.notified = false; st.lastRemind = 0; }
    } else if (!onLogin()) st.elapsed += dt / 1000;                      // real time: fills in exactly the time you set
    if (!st.breakUntil && !onLogin() && st.elapsed >= st.interval * 60 && now > st.snooze) {
      if (!st.notified) { st.notified = true; st.lastRemind = now; remind(); save(true); }
      else if (now - st.lastRemind > 10 * 60000) { st.lastRemind = now; remind(); save(true); }   // still not taken: remind again every 10 minutes
    }
    save(false); render();
  }
  ['mousemove', 'keydown', 'pointerdown', 'wheel', 'touchstart'].forEach(function (n) { window.addEventListener(n, function () { lastInput = Date.now(); }, { passive: true, capture: true }); });
  function start() { build(); render(); setInterval(tick, 1000); window.__ksBreak = { state: function () { return st; }, set: function (o) { Object.assign(st, o); save(true); render(); } }; }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
