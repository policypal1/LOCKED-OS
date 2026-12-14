/* Locked OS workout studio. Original workout keys and saved logs stay compatible. */
const LockedOsWorkoutCore = (() => {
  'use strict';
  const EFFECTIVE = '2026-12-08';
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const NAMES = ['Chest + side delts', 'Back + rear delts', 'Arms', 'Legs + Abs'];
  const EXERCISES = {
    'Chest + side delts': ['Incline Dumbbell Bench Press', 'Machine Chest Press', 'Cable Fly / Pec Deck', 'Cable Lateral Raise', 'Machine Lateral Raise'],
    'Back + rear delts': ['Lat Pulldown', 'Chest-Supported Row', 'Seated Row', 'Reverse Pec Deck', 'Cable Rear Delt Extensions'],
    Arms: ['Triceps Pressdown', 'Overhead Cable Triceps Extension', 'Cable Curl', 'Incline Dumbbell Curl'],
    'Legs + Abs': ['Hack Squat', 'Leg Extension', 'Leg Curl', 'Calf Raise', 'Cable Crunch / Ab Machine']
  };
  const copy = value => JSON.parse(JSON.stringify(value));
  const fingerprint = value => {
    if (value === undefined || value === null) return 'null';
    if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
    if (typeof value === 'object') return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${fingerprint(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  };
  const sessionFingerprint = session => fingerprint(session ? {
    id:session.id, date:session.date, workout:session.workout,
    completed:Boolean(session.completed), updatedAt:session.updatedAt || session.updated_at || '',
    exercises:session.exercises || []
  } : null);
  const staleDraft = (draft, latest) => {
    if (typeof draft?.baseSessionFingerprint !== 'string') return Boolean(latest);
    return draft.baseSessionFingerprint !== sessionFingerprint(latest);
  };
  function mergeSchedule(base, edited, latest) {
    const result = {...latest}, conflicts=[];
    for (const day of DAYS) {
      const before=base?.[day]||'', after=edited?.[day]||'', current=latest?.[day]||'';
      if (after===before) continue;
      if (current!==before && current!==after) { conflicts.push(day); continue; }
      if(after)result[day]=after;else delete result[day];
    }
    return {schedule:result,conflicts};
  }
  const templateContent = template => ({label:template?.label||'',exercises:template?.exercises||[]});
  const templateConflict = (openedRows, latestRows, edited, latest) =>
    fingerprint(openedRows)!==fingerprint(latestRows) && fingerprint(templateContent(edited))!==fingerprint(templateContent(latest));
  const canonical = value => ({ 'Arms + Abs': 'Arms', Legs: 'Legs + Abs', Push: NAMES[0], Pull: NAMES[1] }[value] || (NAMES.includes(value) ? value : ''));
  // A weekday reserves a slot. Completed workouts advance the cycle, while
  // future slots preview what happens if each planned session is completed.
  function rotatingWorkout(key, today, schedule, sessions, days = {}) {
    const cycle = NAMES.slice(0, 3);
    const weekday = date => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
    const slots = DAYS.map(day => canonical(schedule[day]));
    const planned = slots[weekday(key)] || '';
    const cutoff = key < today ? key : today;
    let lastDate = '', lastIndex = -1;
    const consider = (date, name) => {
      const index = cycle.indexOf(canonical(name));
      if (date && date < cutoff && date > lastDate && index >= 0) {
        lastDate = date;
        lastIndex = index;
      }
    };
    for (const row of sessions) {
      if (row.completed || row.done) consider(row.date, row.workout);
    }
    for (const [date, day] of Object.entries(days)) {
      if (!day?.gymWorkout || date < lastDate || date > cutoff) continue;
      if ([day.done, day.looksDone].some(ids => Array.isArray(ids) && ids.includes('gym'))) {
        if (date === key && canonical(day.gymWorkout)) return canonical(day.gymWorkout);
        consider(date, day.gymWorkout);
      }
    }
    if (!cycle.includes(planned)) return planned;
    const distance = (Date.parse(key) - Date.parse(cutoff)) / 86400000;
    const first = weekday(cutoff);
    let index = lastIndex + 1 + Math.floor(distance / 7) * slots.filter(name => cycle.includes(name)).length;
    for (let i = 0; i < distance % 7; i++) {
      if (cycle.includes(slots[(first + i) % 7])) index++;
    }
    return cycle[index % cycle.length];
  }
  function defaultTemplate(workout, day = EFFECTIVE) {
    const key = canonical(workout);
    const names = [...(EXERCISES[key] || [])];
    if (day >= EFFECTIVE && key === 'Arms') names.push('Cable Crunch / Ab Machine');
    if (day >= EFFECTIVE && key === 'Legs + Abs') names.splice(names.indexOf('Cable Crunch / Ab Machine'), 1);
    return { label: day >= EFFECTIVE ? ({ Arms: 'Arms + Abs', 'Legs + Abs': 'Legs' }[key] || key) : key, exercises: names.map(name => ({ name, sets: 2 })) };
  }
  function templateFor(preferences, workout, day = EFFECTIVE) {
    const revisions = preferences?.templates?.[canonical(workout)];
    const revision = (Array.isArray(revisions) ? revisions : []).filter(entry => entry?.effectiveDayKey <= day)
      .sort((a, b) => String(b.effectiveDayKey).localeCompare(String(a.effectiveDayKey)) || String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    return copy(revision || defaultTemplate(workout, day));
  }
  function labelFor(preferences, workout, day, session) {
    const explicit = preferences?.sessionLabels?.[session?.id];
    if (explicit) return explicit;
    if (session) {
      return session.workout || workout;
    }
    return templateFor(preferences, workout, day).label || workout;
  }
  function exercisesFor(preferences, workout, day, session) {
    // A saved workout owns its exercise list, regardless of later template edits.
    if (session?.exercises?.length) return copy(session.exercises);
    return templateFor(preferences, workout, day).exercises.map(exercise => ({
      name: exercise.name, sets: Array.from({ length: Math.min(8, Math.max(1, Number(exercise.sets) || 2)) }, () => ({ weight: '', reps: '' }))
    }));
  }
  function validateExercises(exercises, complete = false) {
    if (!Array.isArray(exercises) || !exercises.length) return 'Add an exercise first.';
    for (const exercise of exercises) {
      if (!String(exercise.name || '').trim()) return 'Name each exercise.';
      for (const set of exercise.sets || []) {
        const weight = Number(set.weight || 0), reps = Number(set.reps || 0);
        if (!Number.isFinite(weight) || weight < 0 || weight > 2000 || !Number.isFinite(reps) || reps < 0 || reps > 100 || !Number.isInteger(reps)) return 'Use 0–2,000 lb and whole-number reps from 0–100.';
        if (complete && weight > 0 && reps === 0) return 'Add reps for each entered weight, or clear the set.';
      }
    }
    return '';
  }
  return { rotatingWorkout, EFFECTIVE, DAYS, NAMES, EXERCISES, copy, fingerprint, sessionFingerprint, staleDraft, mergeSchedule, templateContent, templateConflict, canonical, defaultTemplate, templateFor, labelFor, exercisesFor, validateExercises };
})();
if (typeof module === 'object' && module.exports) module.exports = LockedOsWorkoutCore;

(() => {
  'use strict';
  if (typeof document === 'undefined') return;
  const Core = LockedOsWorkoutCore;
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const DRAFT_KEY = 'locked_os_workout_studio_drafts_v1';
  const RECOVER_DRAFT_KEY = 'locked_os_workout_studio_reviewed_draft_v1';
  const icons = {
    tune: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--card,#fff)"/><circle cx="15" cy="17" r="3" fill="var(--card,#fff)"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 5v14M5 12h14"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m5 12 4 4L19 6"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m14 6-6 6 6 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m10 6 6 6-6 6"/></svg>',
    move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m8 9 4-4 4 4m-4-4v14m-4-4 4 4 4-4"/></svg>'
  };
  let selectedDate = '', view = 'session', mounted = false, signature = '', form = null, historyLimit = 12;
  let reviewedDraft = null;
  try { reviewedDraft = JSON.parse(sessionStorage.getItem(RECOVER_DRAFT_KEY) || 'null'); } catch (_) {}
  let drafts = {};
  try { drafts = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}'); } catch (_) {}
  if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts)) drafts = {};
  // Continue an in-progress draft from the prior editor without changing a log.
  try {
    const legacy = JSON.parse(sessionStorage.getItem('locked_os_gym_drafts_v1') || '{}');
    for (const [date, draft] of Object.entries(legacy)) {
      if (!drafts[date] && draft?.edited && Array.isArray(draft.exercises)) drafts[date] = Core.copy(draft);
    }
  } catch (_) {}
  const today = () => typeof getTodayKey === 'function' ? getTodayKey() : new Date().toLocaleDateString('en-CA');
  const validDate = key => typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(new Date(`${key}T12:00:00`).getTime()) && dateKey(new Date(`${key}T12:00:00`))===key;
  const localDate = key => new Date(`${key}T12:00:00`);
  const dateKey = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const shiftDate = (key, amount) => { const date = localDate(key); date.setDate(date.getDate()+amount); return dateKey(date); };
  const weekday = key => localDate(key).toLocaleDateString('en-US', {weekday:'long'});
  const shortDate = key => localDate(key).toLocaleDateString(undefined, {month:'short',day:'numeric'});
  const preferences = () => typeof state === 'undefined' ? {} : (state.meta?.workoutStudio || {});
  const gym = () => typeof state === 'undefined' ? {} : (state.meta?.gymClean || {});
  const sessions = () => Array.isArray(gym().sessions) ? gym().sessions : [];
  const schedule = () => gym().schedule || {Monday:'Arms', Thursday:Core.NAMES[0], Friday:Core.NAMES[1]};
  const rotating = () => preferences().rotateUpper === true;
  function workoutOn(key) {
    if (!rotating()) return Core.canonical(schedule()[weekday(key)]);
    return Core.canonical(sessionFor(key)?.workout) ||
      Core.rotatingWorkout(key, today(), schedule(), sessions(), state.days);
  }
  const sessionFor = key => sessions().filter(entry=>entry.date===key).sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')) || Number(b.completed)-Number(a.completed))[0] || null;
  const label = (workout, key = today(), session = null) => Core.labelFor(preferences(),workout,key,session);
  const shortLabel = (workout,key=today(),saved=null) => {
    const name=workout?label(workout,key,saved):'';
    return ({'Chest + side delts':'Chest','Back + rear delts':'Back'}[name] || name || 'Rest');
  };
  const notify = message => { if (typeof toast === 'function') toast(message); };
  function save() {
    try { return typeof saveState === 'function' && saveState() !== false; }
    catch(error) { console.warn('Workout save failed',error); return false; }
  }
  function prefsForWrite() {
    state.meta ||= {};
    state.meta.workoutStudio ||= {version:1};
    return state.meta.workoutStudio;
  }
  function rememberDraft() {
    if (!form) return;
    form.edited = true;
    drafts[selectedDate] = Core.copy(form);
    try { sessionStorage.setItem(DRAFT_KEY,JSON.stringify(drafts)); } catch (_) {}
    window.lockedOsGymDraftDirty = true;
    if ($('wsSaveStatus')) $('wsSaveStatus').textContent = 'Unsaved changes';
  }
  function nextWorkout(key, direction = 1, includeCurrent = false) {
    for (let offset = includeCurrent ? 0 : 1; offset < 60; offset++) {
      const candidate=shiftDate(key,offset*direction);
      if (candidate < '2026-09-11') return '';
      if(workoutOn(candidate)) return candidate;
    }
    return '';
  }
  function getForm(key) {
    if(drafts[key]) return Core.copy(drafts[key]);
    const saved=sessionFor(key),workout=Core.canonical(saved?.workout)||workoutOn(key);
    return {workout, exercises:Core.exercisesFor(preferences(),workout,key,saved), edited:false, baseSessionFingerprint:Core.sessionFingerprint(saved)};
  }
  function previousSets(name, before) {
    const normalized = value => String(value||'').toLowerCase().replace(/[\s,/_-]+/g,' ').trim();
    const key=normalized(name);
    for(const session of [...sessions()].filter(entry=>entry.date<before).sort((a,b)=>b.date.localeCompare(a.date))) {
      const match=session.exercises?.find(exercise=>normalized(exercise.name)===key || key==='seated row'&&normalized(exercise.name)==='seated cable row both arms');
      const sets=(match?.sets||[]).filter(set=>Number(set.reps)>0);
      if(sets.length) return {date:session.date,sets};
    }
    return null;
  }
  function mount() {
    const page=$('gymPage');
    if (!page) return false;
    if (!$('workoutStudio')) {
      const studio=document.createElement('section');
      studio.id='workoutStudio';studio.className='workout-studio';
      studio.innerHTML=`
        <div class="ws-heading"><div><p class="ws-eyebrow">YOUR TRAINING</p><h2>Training</h2></div><button class="ws-button ws-plan-button" id="wsEditPlan" type="button">${icons.tune}<span>Edit plan</span></button></div>
        <section class="ws-plan-card" aria-label="Weekly training plan"><div class="ws-plan-meta"><span id="wsPlanCount"></span><button type="button" class="ws-text-button" id="wsLegsShortcut"></button></div><div class="ws-week" id="wsWeek"></div></section>
        <nav class="ws-view-tabs" aria-label="Workout views"><button type="button" data-ws-view="session" class="active" aria-current="page">Session</button><button type="button" data-ws-view="history">History</button><button type="button" data-ws-view="progress">Progress</button></nav>
        <div id="wsSessionPane"><div class="ws-session-toolbar"><div><p id="wsSessionDate" class="ws-eyebrow"></p><h3 id="wsSessionTitle"></h3></div><div class="ws-date-actions"><button class="ws-icon-button" id="wsPrev" type="button" aria-label="Previous training day">${icons.back}</button><button class="ws-button ws-small" id="wsToday" type="button">Today</button><button class="ws-icon-button" id="wsNext" type="button" aria-label="Next training day">${icons.next}</button></div></div><div class="ws-session-controls"><label>Date<input type="date" id="wsDate" min="2026-09-11" aria-label="Workout date"></label><label>Workout<select id="wsWorkout" aria-label="Workout to log"></select></label><button class="ws-text-button" id="wsEditExercises" type="button">Edit exercises</button></div><div id="wsWorkoutBody"></div><div class="ws-save-bar" id="wsSaveBar"><div class="ws-save-message"><span id="wsSaveStatus" role="status"></span><button class="ws-text-button" id="wsReviewDraft" type="button" hidden>Review saved log</button><button class="ws-text-button" id="wsRestoreDraft" type="button" hidden>Restore previous draft</button></div><div class="ws-save-actions"><button class="ws-button" id="wsSaveDraft" type="button">Save draft</button><button class="ws-button ws-primary" id="wsComplete" type="button">${icons.check}<span>Complete workout</span></button></div></div></div>
        <div id="wsHistoryPane" hidden><div class="ws-history-heading"><h3>Training history</h3><label class="ws-filter-label">Workout<select id="wsHistoryFilter" aria-label="Filter workout history"><option value="">All workouts</option>${Core.NAMES.map(name=>`<option value="${escape(name)}">${escape(label(name))}</option>`).join('')}</select></label></div><div id="wsHistoryList"></div><button type="button" id="wsMoreHistory" class="ws-button ws-more">Show more</button></div>
        <div id="wsProgressPane" hidden><div id="wsProgressSlot"></div></div>`;
      const switcher=$('losGymSwitch');
      if(switcher) switcher.insertAdjacentElement('afterend',studio); else page.prepend(studio);
      studio.addEventListener('click',handleClick);
      studio.addEventListener('input',handleInput);
      studio.addEventListener('change',handleChange);
      mounted=true;
    }
    page.classList.add('workout-studio-enabled');
    for(const child of page.children) {
      if(child.matches('.clean-gym-page,.clean-gym-hero,.clean-gym-week-card,.clean-gym-log-card,.clean-gym-history-card,.clean-gym-panel') && child.id!=='gymProgressV3') child.dataset.wsLegacy='true';
    }
    const progress=$('gymProgressV3');
    if(progress&&$('wsProgressSlot')&&progress.parentElement!==$('wsProgressSlot')) $('wsProgressSlot').append(progress);
    return true;
  }
  function renderPlan() {
    if(!$('wsWeek'))return;
    const current=schedule(),count=Object.keys(current).filter(day=>Core.canonical(current[day])).length;
    $('wsPlanCount').textContent=`${count} training day${count===1?'':'s'} / week${rotating()?' · Rotating':''}`;
    const hasLegs=Object.values(current).includes('Legs + Abs');
    $('wsLegsShortcut').textContent=hasLegs?'Legs enabled':'Add legs';
    $('wsLegsShortcut').classList.toggle('is-enabled',hasLegs);
    const anchor=validDate(selectedDate)?selectedDate:today();
    const monday=shiftDate(anchor,-((localDate(anchor).getDay()+6)%7));
    $('wsWeek').innerHTML=Core.DAYS.map((day,index)=>{
      const key=shiftDate(monday,index),saved=sessionFor(key),workout=Core.canonical(saved?.workout)||workoutOn(key);
      return `<button class="ws-day${key===today()?' is-today':''}${key===selectedDate?' selected':''}${!workout?' is-rest':''}" type="button" data-ws-date="${key}" aria-label="${day}, ${escape(workout?label(workout,key,saved):'Rest day')}" aria-pressed="${key===selectedDate}"><span>${day.slice(0,3)}</span><strong>${escape(shortLabel(workout,key,saved))}</strong><span class="ws-day-mark">${saved?.completed?icons.check:workout?'<span></span>':''}</span></button>`;
    }).join('');
  }
  function renderSession(force = false) {
    const saved=sessionFor(selectedDate),draft=drafts[selectedDate];
    const nextSignature=JSON.stringify({selectedDate,session:saved,planned:workoutOn(selectedDate),template:Core.templateFor(preferences(),draft?.workout||saved?.workout||workoutOn(selectedDate),selectedDate),schedule:schedule()});
    if(!force&&signature===nextSignature)return;
    if(!force&&form?.edited&&$('wsSessionPane')?.contains(document.activeElement))return;
    form=getForm(selectedDate);signature=nextSignature;
    const workout=form.workout,future=selectedDate>today();
    $('wsSessionDate').textContent=localDate(selectedDate).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'});
    $('wsSessionTitle').textContent=workout?label(workout,selectedDate,saved&&Core.canonical(saved.workout)===workout?saved:null):'Recovery day';
    $('wsDate').value=selectedDate;
    $('wsWorkout').innerHTML=`<option value="">Rest day</option>${Core.NAMES.map(name=>`<option value="${escape(name)}"${name===workout?' selected':''}>${escape(label(name,selectedDate))}</option>`).join('')}`;
    $('wsWorkout').disabled=future;
    $('wsSaveBar').hidden=!workout||future;
    $('wsEditExercises').hidden=!workout;
    $('wsSaveStatus').textContent=draft?'Unsaved changes':saved?.completed?'Completed':saved?'Saved draft':'';
    $('wsReviewDraft').hidden=!(form.edited && Core.staleDraft(form,saved));
    $('wsRestoreDraft').hidden=reviewedDraft?.date!==selectedDate;
    if(!$('wsReviewDraft').hidden)$('wsSaveStatus').textContent='This log changed. Your draft is kept.';
    $('wsSaveDraft').textContent=saved?.completed?'Save changes':'Save draft';
    $('wsComplete').disabled=Boolean(saved?.completed&&!draft);
    $('wsComplete').querySelector('span').textContent=saved?.completed?'Completed':'Complete workout';
    if(!workout) {
      const next=nextWorkout(selectedDate,1);
      $('wsWorkoutBody').innerHTML=`<div class="ws-rest"><div class="ws-rest-symbol" aria-hidden="true"><svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M39 29a17 17 0 0 1-20-20 17 17 0 1 0 20 20Z"/></svg></div><h4>A little room to recharge.</h4>${next?`<p>Next: ${escape(label(workoutOn(next),next))} · ${weekday(next)}, ${shortDate(next)}</p><button class="ws-button ws-primary" type="button" data-ws-date="${next}">View next session</button>`:'<button class="ws-button ws-primary" type="button" data-ws-action="plan">Set training days</button>'}</div>`;
      return;
    }
    $('wsWorkoutBody').innerHTML=`${future?'<p class="ws-preview-note">Upcoming session</p>':''}<div class="ws-exercises">${form.exercises.map((exercise,index)=>{
      const previous=previousSets(exercise.name,selectedDate);
      return `<article class="ws-exercise"><div class="ws-exercise-header"><div class="ws-exercise-name"><span class="ws-exercise-index">${String(index+1).padStart(2,'0')}</span><h4>${escape(exercise.name)}</h4></div>${previous?`<button type="button" class="ws-text-button ws-copy-last" data-ws-copy="${index}"${future?' disabled':''}>Use last</button>`:''}</div><div class="ws-sets"><div class="ws-set-labels" aria-hidden="true"><span>Set</span><span>Last time</span><span>Weight · lb</span><span>Reps</span><span></span></div>${exercise.sets.map((set,setIndex)=>renderSet(exercise,index,set,setIndex,previous,future)).join('')}</div>${!future&&exercise.sets.length<8?`<button type="button" class="ws-text-button ws-add-set" data-ws-add-set="${index}">${icons.plus}Add set</button>`:''}</article>`;
    }).join('')}</div>`;
  }
  function renderSet(exercise,exerciseIndex,set,setIndex,previous,future) {
    const last=previous?.sets?.[setIndex];
    const hasReps=Number(set.reps)>0,hasWeight=Number(set.weight)>0;
    const weightValue=set.weight===0&&!hasReps?'':set.weight??'';
    const repsValue=set.reps===0?'':set.reps??'';
    return `<div class="ws-set${hasReps?' has-value':''}" data-ws-set-row="${exerciseIndex}:${setIndex}"><span class="ws-set-number">${setIndex+1}</span><span class="ws-last">${last?`${Number(last.weight)||'BW'} × ${Number(last.reps)}`:'—'}</span><input type="number" inputmode="decimal" min="0" max="2000" step="0.5" aria-label="${escape(exercise.name)}, set ${setIndex+1} weight in pounds" data-ws-exercise="${exerciseIndex}" data-ws-set="${setIndex}" data-ws-field="weight" value="${escape(weightValue)}" placeholder="0"${future?' disabled':''}><input type="number" inputmode="numeric" min="0" max="100" step="1" aria-label="${escape(exercise.name)}, set ${setIndex+1} reps" data-ws-exercise="${exerciseIndex}" data-ws-set="${setIndex}" data-ws-field="reps" value="${escape(repsValue)}" placeholder="—"${future?' disabled':''}>${!future&&exercise.sets.length>1?`<button type="button" class="ws-icon-button ws-remove-set" data-ws-remove-set="${exerciseIndex}:${setIndex}" aria-label="Remove ${escape(exercise.name)} set ${setIndex+1}">${icons.close}</button>`:'<span></span>'}</div>`;
  }
  function renderHistory() {
    if(!$('wsHistoryList'))return;
    const filter=$('wsHistoryFilter').value;
    const list=[...sessions()].filter(entry=>validDate(entry.date)&&(!filter||Core.canonical(entry.workout)===filter)).sort((a,b)=>b.date.localeCompare(a.date));
    $('wsHistoryList').innerHTML=list.slice(0,historyLimit).map(session=>{
      const count=(session.exercises||[]).reduce((n,exercise)=>n+(exercise.sets||[]).filter(set=>Number(set.reps)>0).length,0);
      return `<button type="button" class="ws-history-row" data-ws-date="${session.date}"><span class="ws-history-date"><strong>${shortDate(session.date)}</strong><span>${weekday(session.date)}</span></span><span class="ws-history-name"><strong>${escape(label(session.workout,session.date,session))}</strong><span>${count?`${count} logged set${count===1?'':'s'}`:'No set details'}</span></span><span class="ws-status-chip ${session.completed?'is-complete':''}">${session.completed?'Complete':'Draft'}</span>${icons.next}</button>`;
    }).join('')||'<div class="ws-empty">Your saved sessions will appear here.</div>';
    $('wsMoreHistory').hidden=list.length<=historyLimit;
  }
  function render(options = {}) {
    if(typeof state==='undefined'||!mount())return;
    if(!validDate(selectedDate))selectedDate=today();
    renderPlan();
    $('wsSessionPane').hidden=view!=='session';$('wsHistoryPane').hidden=view!=='history';$('wsProgressPane').hidden=view!=='progress';
    document.querySelectorAll('[data-ws-view]').forEach(button=>{const active=button.dataset.wsView===view;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');});
    if(view==='session')renderSession(Boolean(options.force));
    if(view==='history')renderHistory();
    if(view==='progress'){window.lockedOsRenderGymProgress?.();mount();}
  }
  function selectDate(key) {
    if(!validDate(key)||key<'2026-09-11')return false;
    selectedDate=key;signature='';form=null;view='session';window.lockedOsGymDraftDirty=Boolean(drafts[key]);
    $('losLogTab')?.click();render({force:true});return true;
  }
  function markInvalid(input) { input.setAttribute('aria-invalid',String(!input.checkValidity())); }
  function handleInput(event) {
    const input=event.target.closest('[data-ws-field]');if(!input||!form)return;
    const exercise=form.exercises[Number(input.dataset.wsExercise)];const set=exercise?.sets[Number(input.dataset.wsSet)];if(!set)return;
    set[input.dataset.wsField]=input.value;markInvalid(input);rememberDraft();
    input.closest('.ws-set')?.classList.toggle('has-value',Number(set.reps)>0);
    $('wsComplete').disabled=false;
    if($('wsComplete').querySelector('span'))$('wsComplete').querySelector('span').textContent='Complete workout';
  }
  function handleChange(event) {
    if(event.target.id==='wsDate'){selectDate(event.target.value);return;}
    if(event.target.id==='wsHistoryFilter'){historyLimit=12;renderHistory();return;}
    if(event.target.id==='wsWorkout'){
      const workout=Core.canonical(event.target.value);
      const baseSessionFingerprint=form?.baseSessionFingerprint || Core.sessionFingerprint(sessionFor(selectedDate));
      form={workout,exercises:Core.exercisesFor(preferences(),workout,selectedDate,null),edited:true,baseSessionFingerprint};rememberDraft();render({force:true});
    }
  }
  function handleClick(event) {
    const target=event.target.closest('button');if(!target)return;
    if(target.dataset.wsView){view=target.dataset.wsView;render();return;}
    if(target.dataset.wsDate){selectDate(target.dataset.wsDate);return;}
    if(target.id==='wsPrev'||target.id==='wsNext'){const key=nextWorkout(selectedDate,target.id==='wsPrev'?-1:1);if(key)selectDate(key);return;}
    if(target.id==='wsToday'){selectDate(today());return;}
    if(target.id==='wsEditPlan'||target.dataset.wsAction==='plan'){openPlan();return;}
    if(target.id==='wsEditExercises'){openPlan('exercises',form?.workout);return;}
    if(target.id==='wsLegsShortcut'){openPlan('schedule',null,true);return;}
    if(target.id==='wsSaveDraft'||target.id==='wsComplete'){saveWorkout(target.id==='wsComplete');return;}
    if(target.id==='wsReviewDraft'){reviewChangedLog();return;}
    if(target.id==='wsRestoreDraft' && reviewedDraft?.date===selectedDate){
      form=Core.copy(reviewedDraft.draft);rememberDraft();reviewedDraft=null;
      try {sessionStorage.removeItem(RECOVER_DRAFT_KEY);}catch(_){}
      render({force:true});return;
    }
    if(target.id==='wsMoreHistory'){historyLimit+=12;renderHistory();return;}
    if(target.dataset.wsAddSet!==undefined){
      const exercise=form?.exercises[Number(target.dataset.wsAddSet)];if(!exercise||exercise.sets.length>=8)return;
      exercise.sets.push({weight:'',reps:''});rememberDraft();render({force:true});return;
    }
    if(target.dataset.wsRemoveSet){
      const [exerciseIndex,index]=target.dataset.wsRemoveSet.split(':').map(Number),exercise=form?.exercises[exerciseIndex];
      if(!exercise||exercise.sets.length<=1)return;
      const set=exercise.sets[index];if((Number(set.weight)>0||Number(set.reps)>0)&&!window.confirm('Remove this entered set from the draft?'))return;
      exercise.sets.splice(index,1);rememberDraft();render({force:true});return;
    }
    if(target.dataset.wsCopy!==undefined){
      const exercise=form?.exercises[Number(target.dataset.wsCopy)],previous=previousSets(exercise?.name,selectedDate);if(!exercise||!previous)return;
      exercise.sets=exercise.sets.map((set,index)=>{const last=previous.sets[index];return Number(set.reps)>0||Number(set.weight)>0||!last?set:Core.copy(last);});
      rememberDraft();render({force:true});
    }
  }
  function saveWorkout(complete = false) {
    if(!form?.workout||selectedDate>today())return false;
    const existing=sessionFor(selectedDate);
    if(Core.staleDraft(form,existing)){
      rememberDraft();$('wsSaveStatus').textContent='This log changed. Review the saved version before saving.';
      $('wsReviewDraft').hidden=false;return false;
    }
    const error=Core.validateExercises(form.exercises,complete);
    if(error){$('wsSaveStatus').textContent=error;return false;}
    if(existing&&Core.canonical(existing.workout)!==form.workout&&!window.confirm(`Replace this date’s ${existing.workout} log with ${label(form.workout,selectedDate)}?`))return false;
    const previous=Core.copy(sessions()),oldPrefs=Core.copy(preferences());
    const oldDay=state.days?.[selectedDate] ? Core.copy(state.days[selectedDate]) : null;
    state.meta ||= {};state.meta.gymClean ||= {schedule:Core.copy(schedule()),sessions:[]};
    if (!Array.isArray(state.meta.gymClean.sessions)) state.meta.gymClean.sessions=[];
    const session={...existing,id:existing?.id||`gym-studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,6)}`,date:selectedDate,workout:form.workout,completed:complete||Boolean(existing?.completed),savedInGymEditor:true,updatedAt:new Date().toISOString(),exercises:form.exercises.map(exercise=>({name:exercise.name,sets:exercise.sets.map(set=>({weight:Number(set.weight||0),reps:Number(set.reps||0)}))}))};
    const index=state.meta.gymClean.sessions.findIndex(entry=>(existing&&entry.id===existing.id) || entry.date===selectedDate);
    if(index>=0)state.meta.gymClean.sessions[index]=session;else state.meta.gymClean.sessions.push(session);
    const p=prefsForWrite();p.sessionLabels ||= {};p.sessionLabels[session.id]=existing&&Core.canonical(existing.workout)===form.workout?label(session.workout,selectedDate,existing):label(session.workout,selectedDate);
    if (session.completed && typeof ensureDay === 'function') ensureDay(selectedDate).gymWorkout=form.workout;
    if(!save()){state.meta.gymClean.sessions=previous;state.meta.workoutStudio=oldPrefs;if(oldDay)state.days[selectedDate]=oldDay;else if(state.days)delete state.days[selectedDate];$('wsSaveStatus').textContent='Could not save. Your draft is kept.';return false;}
    try{window.lockedOsBackupGymSessions?.();}catch(_){}
    delete drafts[selectedDate];
    if(reviewedDraft?.date===selectedDate){reviewedDraft=null;try{sessionStorage.removeItem(RECOVER_DRAFT_KEY);}catch(_){}}
    try{sessionStorage.setItem(DRAFT_KEY,JSON.stringify(drafts));const oldDrafts=JSON.parse(sessionStorage.getItem('locked_os_gym_drafts_v1')||'{}');delete oldDrafts[selectedDate];sessionStorage.setItem('locked_os_gym_drafts_v1',JSON.stringify(oldDrafts));}catch(_){}
    form.edited=false;window.lockedOsGymDraftDirty=false;signature='';
    document.dispatchEvent(new CustomEvent('locked-os-workout-saved',{detail:{dayKey:selectedDate}}));
    render({force:true});notify(complete?'Workout completed.':'Workout saved.');return true;
  }
  function reviewChangedLog() {
    if(!form)return;
    $('wsDraftConflictDialog')?.remove();
    const date=selectedDate,latest=sessionFor(date),fingerprint=Core.sessionFingerprint(latest);
    const dialog=document.createElement('dialog');dialog.id='wsDraftConflictDialog';dialog.className='ws-dialog';
    dialog.setAttribute('aria-labelledby','wsDraftConflictTitle');
    const details=exercises=>(exercises||[]).map(exercise=>`<div class="ws-conflict-exercise"><strong>${escape(exercise.name)}</strong><span>${(exercise.sets||[]).map(set=>`${Number(set.weight)||'BW'} × ${Number(set.reps)||'—'}`).join(' · ')}</span></div>`).join('')||'<p>No saved set details.</p>';
    dialog.innerHTML=`<div class="ws-dialog-header"><div><p class="ws-eyebrow">${escape(shortDate(date))}</p><h2 id="wsDraftConflictTitle">Review this workout</h2></div><button type="button" class="ws-icon-button" data-review-close aria-label="Close workout review">${icons.close}</button></div><p class="ws-review-note">A newer saved log is available. Your draft is still here.</p><div class="ws-conflict-columns"><section><h3>Your draft</h3>${details(form.exercises)}</section><section><h3>Saved log</h3>${latest?details(latest.exercises):'<p>No saved workout for this date.</p>'}</section></div><p class="ws-error" id="wsDraftReviewError" role="alert"></p><div class="ws-dialog-footer"><span>Loading the saved log can be undone.</span><div><button type="button" class="ws-button" data-review-close>Keep editing</button><button type="button" class="ws-button ws-primary" id="wsLoadLatestLog">Load saved log</button></div></div>`;
    document.body.append(dialog);
    const opener=document.activeElement;
    dialog.addEventListener('close',()=>{dialog.remove();opener?.focus?.();},{once:true});
    dialog.querySelectorAll('[data-review-close]').forEach(button=>button.addEventListener('click',()=>dialog.close()));
    $('wsLoadLatestLog').addEventListener('click',()=>{
      if(Core.sessionFingerprint(sessionFor(date))!==fingerprint){dialog.close();reviewChangedLog();return;}
      reviewedDraft={date,draft:Core.copy(form)};
      try {sessionStorage.setItem(RECOVER_DRAFT_KEY,JSON.stringify(reviewedDraft));}catch(_){}
      delete drafts[date];
      try {sessionStorage.setItem(DRAFT_KEY,JSON.stringify(drafts));}catch(_){}
      form=null;signature='';window.lockedOsGymDraftDirty=false;
      dialog.close();render({force:true});$('wsSaveStatus').textContent='Loaded the saved log.';
    });
    dialog.showModal();
  }
  function openPlan(initialTab = 'schedule', initialWorkout = '', focusLegs = false) {
    if(typeof state==='undefined')return;
    $('wsPlanDialog')?.remove();
    let tab=initialTab==='exercises'?'exercises':'schedule';
    let editingWorkout=Core.canonical(initialWorkout)||'Arms';
    let openingSchedule=Core.copy(schedule());
    let plan=Core.copy(openingSchedule);
    let initialRotation=rotating(), rotateUpper=initialRotation;
    const templates=Object.fromEntries(Core.NAMES.map(name=>[name,Core.templateFor(preferences(),name,today())]));
    let openingTemplates=Core.copy(templates);
    let openingTemplateRows=Core.copy(preferences().templates||{});
    const changed=new Set();
    const dialog=document.createElement('dialog');dialog.id='wsPlanDialog';dialog.className='ws-dialog';
    dialog.setAttribute('aria-labelledby','wsPlanTitle');
    dialog.innerHTML=`<form id="wsPlanForm"><div class="ws-dialog-header"><div><p class="ws-eyebrow">MAKE IT YOURS</p><h2 id="wsPlanTitle">Training plan</h2></div><button type="button" class="ws-icon-button" data-ws-close aria-label="Close training plan">${icons.close}</button></div><div class="ws-dialog-tabs"><button type="button" data-ws-plan-tab="schedule">Schedule</button><button type="button" data-ws-plan-tab="exercises">Exercises</button></div><div id="wsPlanContent"></div><p id="wsPlanError" role="alert" class="ws-error"></p><button type="button" class="ws-text-button" id="wsReloadPlan" hidden>Load latest plan</button><div class="ws-dialog-footer"><span>Applies to new sessions.</span><div><button type="button" class="ws-button" data-ws-close>Cancel</button><button type="submit" class="ws-button ws-primary">Save plan</button></div></div></form>`;
    document.body.append(dialog);
    const opener=document.activeElement;
    dialog.addEventListener('close',()=>{dialog.remove();opener?.focus?.();},{once:true});
    dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
    function repaint(){
      dialog.querySelectorAll('[data-ws-plan-tab]').forEach(button=>{button.classList.toggle('active',button.dataset.wsPlanTab===tab);button.setAttribute('aria-pressed',String(button.dataset.wsPlanTab===tab));});
      if(tab==='schedule'){
        const legDay=Core.DAYS.find(day=>plan[day]==='Legs + Abs');
        $('wsPlanContent').innerHTML=`<div class="ws-legs-option"><div><strong>Rotate upper body</strong><span>Chest → Back → Arms + Abs. Missed workouts carry over. Legs and rest stay fixed.</span></div><label class="ws-switch"><input type="checkbox" id="wsRotateUpper" aria-label="Rotate upper body"${rotateUpper?' checked':''}><span></span></label></div>
        <div class="ws-legs-option"><div><strong>Leg day</strong><span>${legDay?`${legDay} · ${label('Legs + Abs')}`:'Paused. Add it back anytime.'}</span></div><label class="ws-switch"><input type="checkbox" id="wsLegsToggle" aria-label="Include a leg day"${legDay?' checked':''}><span></span></label></div><div class="ws-schedule-fields">${Core.DAYS.map(day=>`<label><span>${day}</span><select data-ws-schedule-day="${day}" aria-label="${day} workout"><option value="">Rest</option>${rotateUpper?`<option value="upper"${Core.NAMES.slice(0,3).includes(Core.canonical(plan[day]))?' selected':''}>Upper body</option>`:''}${(rotateUpper?Core.NAMES.slice(3):Core.NAMES).map(name=>`<option value="${escape(name)}"${plan[day]===name?' selected':''}>${escape(templates[name].label)}</option>`).join('')}</select></label>`).join('')}</div>`;
      }else{
        const template=templates[editingWorkout];
        const catalogue=[...new Set([...Object.values(Core.EXERCISES).flat(),...sessions().flatMap(session=>(session.exercises||[]).map(exercise=>exercise.name))])].sort();
        $('wsPlanContent').innerHTML=`<div class="ws-template-select"><label>Workout<select id="wsTemplateSelect">${Core.NAMES.map(name=>`<option value="${escape(name)}"${name===editingWorkout?' selected':''}>${escape(templates[name].label)}</option>`).join('')}</select></label><label>Display name<input id="wsTemplateName" maxlength="48" value="${escape(template.label)}" required></label></div><div class="ws-template-rows">${template.exercises.map((exercise,index)=>`<div class="ws-template-row"><span class="ws-template-name">${escape(exercise.name)}</span><label><span class="ws-sr-only">${escape(exercise.name)} sets</span><select data-ws-template-sets="${index}" aria-label="${escape(exercise.name)} sets">${Array.from({length:8},(_,i)=>`<option value="${i+1}"${Number(exercise.sets)===i+1?' selected':''}>${i+1} set${i===0?'':'s'}</option>`).join('')}</select></label><div class="ws-template-order"><button type="button" class="ws-icon-button" data-ws-move="${index}:-1" aria-label="Move ${escape(exercise.name)} earlier"${index===0?' disabled':''}>${icons.back}</button><button type="button" class="ws-icon-button" data-ws-move="${index}:1" aria-label="Move ${escape(exercise.name)} later"${index===template.exercises.length-1?' disabled':''}>${icons.next}</button><button type="button" class="ws-icon-button" data-ws-remove-exercise="${index}" aria-label="Remove ${escape(exercise.name)} from template">${icons.close}</button></div></div>`).join('')}</div><div class="ws-add-exercise"><label>Add exercise<input list="wsExerciseNames" id="wsNewExercise" placeholder="Choose or type an exercise" maxlength="100"><datalist id="wsExerciseNames">${catalogue.map(name=>`<option value="${escape(name)}"></option>`).join('')}</datalist></label><button class="ws-button" type="button" id="wsAddExercise">${icons.plus}Add</button></div>`;
      }
    }
    dialog.addEventListener('change',event=>{
      const target=event.target;
      if(target.id==='wsRotateUpper'){rotateUpper=target.checked;repaint();}
      else if(target.dataset.wsScheduleDay){
        const day=target.dataset.wsScheduleDay;
        if(target.value==='upper')plan[day]=Core.NAMES.slice(0,3).includes(openingSchedule[day])?openingSchedule[day]:Core.NAMES[0];
        else if(target.value)plan[day]=target.value;
        else delete plan[day];
        repaint();
      }
      else if(target.id==='wsLegsToggle'){
        if(!target.checked){for(const day of Core.DAYS)if(plan[day]==='Legs + Abs')delete plan[day];}
        else{const day=['Tuesday',...Core.DAYS].find(day=>!plan[day]);if(day)plan[day]='Legs + Abs';else $('wsPlanError').textContent='Choose a rest day for legs.';}
        repaint();
      }else if(target.id==='wsTemplateSelect'){editingWorkout=target.value;repaint();}
      else if(target.dataset.wsTemplateSets!==undefined){templates[editingWorkout].exercises[Number(target.dataset.wsTemplateSets)].sets=Number(target.value);changed.add(editingWorkout);}
    });
    dialog.addEventListener('input',event=>{if(event.target.id==='wsTemplateName'){templates[editingWorkout].label=event.target.value;changed.add(editingWorkout);}});
    dialog.addEventListener('click',event=>{
      const button=event.target.closest('button');if(!button)return;
      if(button.hasAttribute('data-ws-close')){dialog.close();return;}
      if(button.id==='wsReloadPlan'){
        openingSchedule=Core.copy(schedule());plan=Core.copy(openingSchedule);
        initialRotation=rotating();rotateUpper=initialRotation;
        for(const name of Core.NAMES)templates[name]=Core.templateFor(preferences(),name,today());
        openingTemplates=Core.copy(templates);openingTemplateRows=Core.copy(preferences().templates||{});changed.clear();
        $('wsPlanError').textContent='';$('wsReloadPlan').hidden=true;repaint();return;
      }
      if(button.dataset.wsPlanTab){tab=button.dataset.wsPlanTab;repaint();return;}
      if(button.dataset.wsMove){const [index,delta]=button.dataset.wsMove.split(':').map(Number),items=templates[editingWorkout].exercises;[items[index],items[index+delta]]=[items[index+delta],items[index]];changed.add(editingWorkout);repaint();return;}
      if(button.dataset.wsRemoveExercise!==undefined){templates[editingWorkout].exercises.splice(Number(button.dataset.wsRemoveExercise),1);changed.add(editingWorkout);repaint();return;}
      if(button.id==='wsAddExercise'){
        const name=$('wsNewExercise').value.trim().replace(/\s+/g,' '),items=templates[editingWorkout].exercises;
        if(!name)return;
        if(items.some(exercise=>exercise.name.toLowerCase()===name.toLowerCase())){$('wsPlanError').textContent='That exercise is already in this workout.';return;}
        if(items.length>=20){$('wsPlanError').textContent='Use up to 20 exercises per workout.';return;}
        items.push({name,sets:2});changed.add(editingWorkout);$('wsPlanError').textContent='';repaint();
      }
    });
    $('wsPlanForm').addEventListener('submit',event=>{
      event.preventDefault();
      const merged=Core.mergeSchedule(openingSchedule,plan,schedule());
      if(merged.conflicts.length){$('wsPlanError').textContent=`${merged.conflicts.join(', ')} changed on another device. Load the latest plan before saving.`;$('wsReloadPlan').hidden=false;return;}
      if(!Object.values(merged.schedule).some(name=>Core.canonical(name))){$('wsPlanError').textContent='Choose at least one training day.';return;}
      const modified=[...changed].filter(name=>Core.fingerprint(Core.templateContent(templates[name]))!==Core.fingerprint(Core.templateContent(openingTemplates[name])));
      for(const name of modified){
        const template=templates[name],latest=Core.templateFor(preferences(),name,today());
        if(!template.label.trim()||!template.exercises.length){$('wsPlanError').textContent='Each workout needs a name and an exercise.';return;}
        if(Core.templateConflict(openingTemplateRows[name],preferences().templates?.[name],template,latest)){
          $('wsPlanError').textContent=`${openingTemplates[name].label} changed on another device. Load the latest plan before saving.`;$('wsReloadPlan').hidden=false;return;
        }
      }
      const scheduleChanged=Core.fingerprint(merged.schedule)!==Core.fingerprint(schedule());
      const rotationChanged=rotateUpper!==initialRotation;
      if(scheduleChanged && rotating()!==initialRotation && !rotationChanged){
        $('wsPlanError').textContent='Rotation changed on another device. Load the latest plan before saving.';
        $('wsReloadPlan').hidden=false;return;
      }
      if(!rotationChanged&&!scheduleChanged&&!modified.length){dialog.close();return;}
      const previousSchedule=Core.copy(schedule()),oldPrefs=Core.copy(preferences()),previousScheduleVersion=state.meta?.gymScheduleVersion;
      state.meta ||= {};state.meta.gymClean ||= {sessions:[]};
      if(scheduleChanged){state.meta.gymClean.schedule=Core.copy(merged.schedule);state.meta.gymScheduleVersion=new Date().toISOString();}
      const p=prefsForWrite();p.templates ||= {};
      if(rotationChanged)p.rotateUpper=rotateUpper;
      for(const name of modified){const revisions=Array.isArray(p.templates[name])?p.templates[name]:[];p.templates[name]=[...revisions.filter(revision=>revision.effectiveDayKey!==today()),{...templates[name],label:templates[name].label.trim(),effectiveDayKey:today(),updatedAt:new Date().toISOString()}];}
      p.updatedAt=new Date().toISOString();
      if(!save()){state.meta.gymClean.schedule=previousSchedule;state.meta.workoutStudio=oldPrefs;if(previousScheduleVersion===undefined)delete state.meta.gymScheduleVersion;else state.meta.gymScheduleVersion=previousScheduleVersion;$('wsPlanError').textContent='Could not save. Try again.';return;}
      signature='';dialog.close();render({force:true});document.dispatchEvent(new CustomEvent('locked-os-plan-changed'));notify('Training plan saved.');
    });
    repaint();dialog.showModal();
    if(focusLegs)$('wsLegsToggle')?.focus();
  }
  function summary() {
    const monday=shiftDate(today(),-((localDate(today()).getDay()+6)%7));
    const end=shiftDate(monday,6);
    const completed=new Set(sessions().filter(session=>session.date>=monday&&session.date<=end&&session.date<=today()&&session.completed).map(session=>session.date)).size;
    const planned=Object.values(schedule()).filter(value=>Core.canonical(value)).length;
    const next=nextWorkout(today(),1,true);
    return {completed,planned,today:workoutOn(today())?label(workoutOn(today()),today()):'Rest day',nextDate:next,nextWorkout:next?label(workoutOn(next),next):''};
  }
  window.lockedOsWorkoutUpgrade={workoutOn,render,openPlan,openSchedule:()=>openPlan('schedule'),openTemplates:workout=>openPlan('exercises',workout),selectDate,summary,displayName:label};
  window.lockedOsWorkoutStudio=window.lockedOsWorkoutUpgrade;
  function install() {
    if(typeof state==='undefined'||!mount())return;
    selectedDate=validDate(selectedDate)?selectedDate:today();
    // The routine checklist consults this hook before recording a workout.
    const fixedWorkoutForDate = window.lockedOsWorkoutForDate;
    window.lockedOsWorkoutForDate = key => rotating() && validDate(key) && key >= '2026-09-11'
      ? workoutOn(key)
      : (fixedWorkoutForDate?.(key) ?? workoutOn(key));
    window.lockedOsRenderGym=render;
    window.lockedOsSelectGymDate=selectDate;
    window.lockedOsGymSelectedDate=()=>selectedDate;
    window.lockedOsSaveGymWorkout=saveWorkout;
    document.addEventListener('click',event=>{
      if(event.target.closest('[data-tab="gymPage"],#losLogTab'))setTimeout(()=>render(),0);
    });
    document.addEventListener('locked-os-day-changed',event=>{if(selectedDate===event.detail?.previousDayKey&&!drafts[selectedDate]){selectedDate=event.detail.dayKey;signature='';}render();});
    document.addEventListener('locked-os-workout-saved',()=>{if(view==='history')renderHistory();renderPlan();});
    // Observe page structure only, to survive one-time legacy panel mounting.
    const observer=new MutationObserver(()=>{
      const rebuilt=!$('workoutStudio');
      mount();
      if(rebuilt)render({force:true});
    });
    observer.observe($('gymPage'),{childList:true});
    render({force:true});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>setTimeout(install,400),{once:true});
  else setTimeout(install,400);
})();
