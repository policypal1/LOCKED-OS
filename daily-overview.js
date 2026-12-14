/* LOCKED OS: Today and Goals. Reads the existing trackers; writes only explicit edits. */
const LockedOsGoalCore = (() => {
  'use strict';
  const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const safeKey = key => !['__proto__','constructor','prototype'].includes(key);
  function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (object(value)) return `{${Object.keys(value).filter(safeKey).sort().map(key=>`${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  }
  const equal = (left,right) => stable(left) === stable(right);
  const timestamp = record => {
    const parsed = Date.parse(record?.updatedAt || '');
    return Number.isFinite(parsed) ? parsed : 0;
  };

  function mergeRecord(before, local, remote) {
    const prior = object(before) ? before : undefined;
    const left = object(local) ? local : undefined;
    const right = object(remote) ? remote : undefined;
    // This feature archives records. Missing records from an older client are
    // not deletion requests, including when its comparison point is absent.
    if (!left || !right) return copy(left || right || prior);
    if (equal(left,right)) return copy(left);
    if (equal(left,prior)) return copy(right);
    if (equal(right,prior)) return copy(left);
    const leftTime = timestamp(left), rightTime = timestamp(right);
    if (leftTime !== rightTime) return copy(leftTime > rightTime ? left : right);
    // Equal-time conflicts resolve identically in both tabs, avoiding a
    // save/refresh oscillation. A goal remains one coherent record.
    return copy(stable(left) > stable(right) ? left : right);
  }

  function mergeMetadata(before, local, remote) {
    if (equal(local,remote)) return copy(local === undefined ? before : local);
    if (local === undefined) return copy(remote === undefined ? before : remote);
    if (remote === undefined) return copy(local);
    if (equal(local,before)) return copy(remote);
    if (equal(remote,before)) return copy(local);
    if (object(local) && object(remote)) {
      const result = {};
      for (const key of new Set([...Object.keys(object(before) ? before : {}),...Object.keys(local),...Object.keys(remote)])) {
        if (!safeKey(key)) continue;
        const value = mergeMetadata(before?.[key],local[key],remote[key]);
        if (value !== undefined) result[key] = value;
      }
      return result;
    }
    return copy(local);
  }

  function merge(before, local, remote) {
    if (![before,local,remote].some(object)) return undefined;
    const result = mergeMetadata(before,local,remote) || {};
    const maps = [before,local,remote].map(source=>object(source?.goals) ? source.goals : {});
    const goals = {};
    for (const id of new Set(maps.flatMap(map=>Object.keys(map)))) {
      if (!safeKey(id)) continue;
      const record = mergeRecord(maps[0][id],maps[1][id],maps[2][id]);
      if (record !== undefined) goals[id] = record;
    }
    if (Object.keys(goals).length || [before,local,remote].some(source=>object(source?.goals))) result.goals = goals;
    const targets = mergeRecord(before?.targets,local?.targets,remote?.targets);
    if (targets !== undefined) result.targets = targets;
    return result;
  }
  return {merge,mergeRecord};
})();
if (typeof module === 'object' && module.exports) module.exports = LockedOsGoalCore;

(() => {
  'use strict';
  if (typeof window === 'undefined') return;
  // Available as soon as this file loads, before the UI or cloud startup.
  window.lockedOsMergeGoals = LockedOsGoalCore.merge;
  if (window.lockedOsOverview) return;

  const KEY = 'experienceGoalsV1';
  const DEFAULT_TARGETS = Object.freeze({ water:100, calories:2200, protein:180 });
  const TARGET_LIMITS = Object.freeze({ water:240, calories:100000, protein:10000 });
  const $ = id => document.getElementById(id);
  const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
  const copy = value => JSON.parse(JSON.stringify(value));
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const format = value => finite(value).toLocaleString(undefined, {maximumFractionDigits:1});
  const clamp = value => Math.min(100,Math.max(0,value));
  const now = () => new Date().toISOString();
  let mounted = false, signature = '', returnFocus = null, renderQueued = false;
  let lastTargetsSignature = '';

  function currentState() {
    return typeof state !== 'undefined' && object(state) ? state : null;
  }
  function data() {
    const value = currentState()?.meta?.[KEY];
    return object(value) ? value : {version:1, goals:{}};
  }
  function dayKey() {
    if (typeof getTodayKey === 'function') return getTodayKey();
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  }
  function localDate(key) {
    const [year,month,day] = String(key).split('-').map(Number);
    return new Date(year,month-1,day,12);
  }
  function keyFor(date) {
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  }
  function shiftDay(key, offset) {
    const date = localDate(key);
    date.setDate(date.getDate()+offset);
    return keyFor(date);
  }
  function validDay(key) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(key || '')) && keyFor(localDate(key)) === key;
  }
  function shortDate(key) {
    return validDay(key) ? localDate(key).toLocaleDateString(undefined,{month:'short',day:'numeric'}) : '';
  }
  function targets() {
    const saved = data().targets;
    return Object.fromEntries(Object.entries(DEFAULT_TARGETS).map(([key,fallback]) => {
      const value = Number(saved?.[key]);
      return [key,Number.isFinite(value) && value > 0 && value <= TARGET_LIMITS[key] ? value : fallback];
    }));
  }
  function allGoals() {
    return Object.values(object(data().goals) ? data().goals : {})
      .filter(goal => object(goal) && goal.id && typeof goal.title === 'string')
      .sort((a,b) => finite(a.order) - finite(b.order) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
  }
  function getGoal(id) {
    const goals = data().goals;
    return object(goals) && Object.prototype.hasOwnProperty.call(goals,id) && object(goals[id]) ? goals[id] : null;
  }
  function goalProgress(goal) {
    const start = finite(goal.start), current = finite(goal.current), target = finite(goal.target);
    const span = target-start;
    if (span === 0) return {percent:current === target ? 100 : 0, complete:current === target};
    const ratio = (current-start)/span;
    return {percent:Math.round(clamp(ratio*100)),complete:ratio >= 1};
  }
  function workoutName(name, key) {
    return window.lockedOsWorkoutUpgrade?.displayName?.(name,key) || name || 'Rest day';
  }
  function summary() {
    const source = currentState() || {}, today = dayKey(), day = source.days?.[today] || {};
    let taskIds = [];
    try {
      // The routine's final ID selector also applies deletion guards that are
      // absent from intermediate task lists. Share its denominator exactly.
      if (typeof getLooksTaskIds === 'function') taskIds = getLooksTaskIds(today);
      else if (typeof getLooksTasks === 'function') taskIds = getLooksTasks(today).map(task=>task.id);
      else if (typeof getLooksRoutine === 'function') taskIds = Object.values(getLooksRoutine(today)).flat().map(task=>task.id);
    } catch { /* Startup can render before the legacy routine is ready. */ }
    const allowed = new Set(taskIds);
    const doneIds = new Set((Array.isArray(day.looksDone) ? day.looksDone : []).filter(id => allowed.has(id)));
    const skippedIds = new Set((Array.isArray(day.looksSkipped) ? day.looksSkipped : []).filter(id => allowed.has(id) && !doneIds.has(id)));
    const routine = {total:taskIds.length,done:doneIds.size,skipped:skippedIds.size,left:Math.max(0,taskIds.length-doneIds.size-skippedIds.size)};
    const food = source.meta?.gymNutritionV1?.entries;
    const entries = Object.values(object(food) ? food : {}).filter(entry => object(entry) && !entry.deletedAt && entry.date === today);
    const nutrition = entries.reduce((sum,entry) => {
      const servings = Math.max(0,finite(entry.servings));
      sum.calories += Math.max(0,finite(entry.calories))*servings;
      sum.protein += Math.max(0,finite(entry.protein))*servings;
      return sum;
    },{calories:0,protein:0,count:entries.length});
    const date = localDate(today), monday = shiftDay(today,-((date.getDay()+6)%7));
    const sessions = Array.isArray(source.meta?.gymClean?.sessions) ? source.meta.gymClean.sessions : [];
    const completed = new Set();
    for (const session of sessions) {
      const key = session.date || session.dayKey;
      if (!validDay(key) || key < monday || key > today) continue;
      const done = typeof window.lockedOsGymSessionComplete === 'function'
        ? window.lockedOsGymSessionComplete(key,session)
        : session.completed === true || session.done === true;
      if (done) completed.add(key);
    }
    for (let offset=0;offset<7;offset++) {
      const key = shiftDay(monday,offset), record = source.days?.[key];
      if (key <= today && [record?.done,record?.looksDone].some(items => Array.isArray(items) && items.includes('gym'))) completed.add(key);
    }
    const schedule = source.meta?.gymClean?.schedule || {};
    const week = Array.from({length:7},(_,offset) => {
      const key = shiftDay(monday,offset), weekday = localDate(key).toLocaleDateString('en-US',{weekday:'long'});
      const name = window.lockedOsWorkoutUpgrade?.workoutOn?.(key) ?? schedule[weekday] ?? '';
      return {key,label:weekday.slice(0,3),scheduled:Boolean(name),name:workoutName(name,key),completed:completed.has(key),today:key===today};
    });
    let next = null;
    for (let offset=0;offset<15 && !next;offset++) {
      const key = shiftDay(today,offset), weekday = localDate(key).toLocaleDateString('en-US',{weekday:'long'});
      const name = window.lockedOsWorkoutUpgrade?.workoutOn?.(key) ?? schedule[weekday] ?? '';
      if (name && !completed.has(key)) next = {key,name:workoutName(name,key)};
    }
    return {today,routine,nutrition,water:Math.max(0,finite(day.waterOz)),week,workoutsDone:completed.size,workoutsTarget:week.filter(day=>day.scheduled).length,next,targets:targets()};
  }

  function icon(name) {
    const paths = {
      water:'<path d="M12 3c-3.6 4.4-6 7.4-6 10.4a6 6 0 0 0 12 0C18 10.4 15.6 7.4 12 3Z"/><path d="M9 14a3 3 0 0 0 3 3"/>',
      training:'<path d="m6 4 2 2-4 4-2-2 4-4Zm12 16-2-2 4-4 2 2-4 4ZM8 8l8 8M9 3l3 3-6 6-3-3m12 12-3-3 6-6 3 3"/>',
      food:'<path d="M8 3v7m-3-7v4a3 3 0 0 0 6 0V3M8 10v11m9-18v18m0-18c-3 3-3 8 0 8h2V3Z"/>',
      target:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".5"/>',
      check:'<path d="m6 12 4 4 8-8"/>',
      plus:'<path d="M12 5v14M5 12h14"/>',
      close:'<path d="m6 6 12 12M18 6 6 18"/>',
      sliders:'<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2"/><circle cx="16" cy="17" r="2"/>'
    };
    return `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.target}</svg>`;
  }
  function navigate(page, subtab) {
    if (window.lockedOsExperience?.navigate) window.lockedOsExperience.navigate(page,subtab);
    else document.querySelector(`[data-tab="${page}"]`)?.click();
    if (page === 'gymPage' && subtab === 'nutrition') {
      const nutritionButton = [...document.querySelectorAll('#gymPage button')].find(button => button.textContent.trim() === 'Nutrition');
      nutritionButton?.click();
    }
  }
  function openTrainingDate(key) {
    if (!validDay(key)) return;
    navigate('gymPage','workout');
    const studio = window.lockedOsWorkoutUpgrade || window.lockedOsWorkoutStudio;
    if (typeof studio?.selectDate === 'function') studio.selectDate(key);
    else window.lockedOsSelectGymDate?.(key);
  }
  function progressBar(value, target, label) {
    return `<progress class="xo-progress" max="${Math.max(1,finite(target,1))}" value="${Math.max(0,Math.min(finite(value),finite(target,1)))}" aria-label="${escape(label)}"></progress>`;
  }
  function goalCard(goal, compact = false) {
    const progress = goalProgress(goal), unit = goal.unit ? ` ${goal.unit}` : '';
    const active = !goal.archivedAt;
    const activeGoals = allGoals().filter(item=>!item.archivedAt);
    const position = activeGoals.findIndex(item=>item.id===goal.id);
    return `<article class="xo-goal-card${goal.paused ? ' xo-goal-paused' : ''}" data-goal="${escape(goal.id)}">
      <div class="xo-goal-top"><h3>${escape(goal.title)}</h3><span class="xo-chip${progress.complete ? ' xo-chip-complete' : ''}">${!active ? 'Archived' : goal.paused ? 'Paused' : progress.complete ? 'Reached' : `${progress.percent}%`}</span></div>
      <p class="xo-goal-value"><strong>${format(goal.current)}</strong><span> / ${format(goal.target)}${escape(unit)}</span></p>
      ${progressBar(progress.percent,100,`${goal.title}: ${progress.percent}% complete`)}
      <div class="xo-goal-meta"><span>${goal.deadline ? `By ${shortDate(goal.deadline)}` : 'No deadline'}</span>${goal.paused ? '<span>Tracking paused</span>' : ''}</div>
      <div class="xo-goal-actions">${active ? `<button class="xo-btn xo-btn-primary xo-btn-small" type="button" data-xo-action="update-goal" data-id="${escape(goal.id)}"${goal.paused ? ' disabled' : ''}>Update</button>` : `<button class="xo-btn xo-btn-primary xo-btn-small" type="button" data-xo-action="restore-goal" data-id="${escape(goal.id)}">Restore</button>`}
      ${compact ? `<button class="xo-btn xo-btn-quiet xo-btn-small" type="button" data-xo-action="goals">Manage</button>` : `<details class="xo-goal-menu"><summary aria-label="Options for ${escape(goal.title)}">Options</summary><div class="xo-goal-menu-items"><button type="button" data-xo-action="edit-goal" data-id="${escape(goal.id)}">Edit goal</button>${active ? `<button type="button" data-xo-action="pause-goal" data-id="${escape(goal.id)}">${goal.paused ? 'Resume' : 'Pause'}</button><button type="button" data-xo-action="move-goal" data-direction="-1" data-id="${escape(goal.id)}"${position<=0 ? ' disabled' : ''}>Move up</button><button type="button" data-xo-action="move-goal" data-direction="1" data-id="${escape(goal.id)}"${position===activeGoals.length-1 ? ' disabled' : ''}>Move down</button><button type="button" data-xo-action="archive-goal" data-id="${escape(goal.id)}">Archive</button>` : ''}</div></details>`}</div>
    </article>`;
  }

  function renderToday(model) {
    const page = $('todayPage');
    if (!page) return;
    const {routine,targets:target} = model;
    const ratio = routine.total ? Math.round(routine.done/routine.total*100) : 0;
    const date = localDate(model.today).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'});
    const focusGoals = allGoals().filter(goal=>!goal.archivedAt && !goal.paused).slice(0,2);
    const targetText = model.workoutsTarget ? `of ${model.workoutsTarget} planned this week` : 'completed this week';
    const nextLabel = model.next ? model.next.key === model.today ? model.next.name : `${shortDate(model.next.key)} · ${model.next.name}` : 'Choose your training days';
    page.innerHTML = `<header class="xo-page-heading"><div><p class="xo-kicker">${escape(date)}</p><h2>Today</h2></div><button class="xo-btn xo-btn-quiet" type="button" data-xo-action="customize">${icon('sliders')}<span>Customize</span></button></header>
      <section class="xo-overview-hero" data-xo-widget="routine"><div class="xo-hero-copy"><p class="xo-kicker">Your daily routine</p><h3>${routine.total && !routine.left ? 'Day, handled.' : 'One thing at a time.'}</h3><p>${routine.total ? `<strong>${routine.done}</strong> complete${routine.skipped ? ` · ${routine.skipped} skipped` : ''} · ${routine.left} remaining` : 'Your routine is ready when you are.'}</p><button type="button" class="xo-btn xo-btn-primary" data-xo-action="routine">${routine.total && !routine.left ? 'View routine' : 'Continue routine'}</button></div><div class="xo-hero-ring" style="--progress:${ratio}" role="img" aria-label="${ratio}% of routine tasks complete"><div><strong>${ratio}<span>%</span></strong><span>complete</span></div></div></section>
      <div class="xo-overview-grid">
        <section class="xo-stat-card" data-xo-widget="training"><div class="xo-stat-head"><span class="xo-stat-icon">${icon('training')}</span><h3>Training</h3></div><p class="xo-stat-value">${model.workoutsDone}<span>${model.workoutsTarget ? ` / ${model.workoutsTarget}` : ''}</span></p><p class="xo-stat-meta">${targetText}</p>${progressBar(model.workoutsDone,model.workoutsTarget || 1,'Completed workouts this week')}<button type="button" class="xo-card-action" data-xo-action="training">Open training</button></section>
        <section class="xo-stat-card" data-xo-widget="water"><div class="xo-stat-head"><span class="xo-stat-icon">${icon('water')}</span><h3>Water</h3></div><p class="xo-stat-value">${format(model.water)}<span> oz</span></p><p class="xo-stat-meta">of ${format(target.water)} oz today</p>${progressBar(model.water,target.water,'Water logged against your daily target')}<button type="button" class="xo-card-action" data-xo-action="add-water">+16 oz</button></section>
        <section class="xo-stat-card" data-xo-widget="nutrition"><div class="xo-stat-head"><span class="xo-stat-icon">${icon('food')}</span><h3>Nutrition</h3></div><p class="xo-stat-value">${format(model.nutrition.calories)}<span> kcal</span></p><p class="xo-stat-meta">${format(model.nutrition.protein)} / ${format(target.protein)} g protein</p>${progressBar(model.nutrition.calories,target.calories,'Calories logged against your daily target')}<button type="button" class="xo-card-action" data-xo-action="nutrition">Log food</button></section>
      </div>
      <section class="xo-week-card" data-xo-widget="week"><div class="xo-section-heading"><div><p class="xo-kicker">This week</p><h3>${escape(nextLabel)}</h3></div><button type="button" class="xo-btn xo-btn-quiet xo-btn-small" data-xo-action="training-plan">Edit split</button></div><div class="xo-week-strip" aria-label="This week's training"><span class="xo-sr-only">Selected training days and completed workouts</span>${model.week.map(day=>`<button type="button" class="xo-week-day${day.today ? ' is-today' : ''}${day.completed ? ' is-complete' : ''}${day.scheduled ? ' is-training' : ''}" data-xo-action="training-date" data-date="${day.key}" aria-label="${escape(`${day.label}, ${shortDate(day.key)}: ${day.completed ? 'completed workout' : day.name}`)}"${day.today ? ' aria-current="date"' : ''}><span>${day.label}</span><strong>${localDate(day.key).getDate()}</strong><span class="xo-week-indicator" aria-hidden="true">${day.completed ? icon('check') : day.scheduled ? '<span></span>' : 'Rest'}</span></button>`).join('')}</div></section>
      <section class="xo-focus-section" data-xo-widget="goals"><div class="xo-section-heading"><div><p class="xo-kicker">Keep moving</p><h3>Your goals</h3></div><button type="button" class="xo-btn xo-btn-quiet xo-btn-small" data-xo-action="goals">Manage goals</button></div>${focusGoals.length ? `<div class="xo-goal-grid">${focusGoals.map(goal=>goalCard(goal,true)).join('')}</div>` : `<div class="xo-empty xo-empty-inline"><span class="xo-stat-icon">${icon('target')}</span><div><strong>Give your progress a direction.</strong><p>Add a goal and keep it in view.</p></div><button type="button" class="xo-btn xo-btn-primary" data-xo-action="new-goal">Add goal</button></div>`}</section>`;
    const widgets = currentState()?.meta?.experiencePreferencesV1?.widgets || {};
    page.querySelectorAll('[data-xo-widget]').forEach(widget => {
      const name = widget.dataset.xoWidget === 'week' ? 'training' : widget.dataset.xoWidget;
      widget.hidden = name !== 'routine' && widgets[name] === false;
    });
    const stats = page.querySelector('.xo-overview-grid');
    if (stats) stats.hidden = [...stats.children].every(card=>card.hidden);
    window.lockedOsExperience?.applyWidgets?.();
  }

  function renderGoals(model) {
    const page = $('goalsPage');
    if (!page) return;
    const goals = allGoals(), active = goals.filter(goal=>!goal.archivedAt), archived = goals.filter(goal=>goal.archivedAt);
    page.innerHTML = `<header class="xo-page-heading"><div><p class="xo-kicker">Your plan. Your pace.</p><h2>Goals</h2></div><button type="button" class="xo-btn xo-btn-primary" data-xo-action="new-goal">${icon('plus')}<span>Add goal</span></button></header>
      <section class="xo-daily-targets"><div class="xo-section-heading"><div><h3>Daily targets</h3></div><button type="button" class="xo-btn xo-btn-quiet xo-btn-small" data-xo-action="targets">Edit targets</button></div><div class="xo-target-grid"><article class="xo-target-card"><span class="xo-stat-icon">${icon('water')}</span><div><span>Water</span><strong>${format(model.targets.water)} <small>oz</small></strong></div></article><article class="xo-target-card"><span class="xo-stat-icon">${icon('food')}</span><div><span>Calories</span><strong>${format(model.targets.calories)} <small>kcal</small></strong></div></article><article class="xo-target-card"><span class="xo-stat-icon">${icon('target')}</span><div><span>Protein</span><strong>${format(model.targets.protein)} <small>g</small></strong></div></article></div></section>
      <div class="xo-section-heading"><h3>In focus</h3><span class="xo-muted">${active.length} goal${active.length===1 ? '' : 's'}</span></div>
      ${active.length ? `<div class="xo-goal-grid">${active.map(goal=>goalCard(goal)).join('')}</div>` : `<div class="xo-empty"><span class="xo-empty-icon">${icon('target')}</span><h3>Start with one goal.</h3><p>Set a target. Update it as you go.</p><button type="button" class="xo-btn xo-btn-primary" data-xo-action="new-goal">Add your first goal</button></div>`}
      ${archived.length ? `<details class="xo-archive"><summary>Archived goals <span>${archived.length}</span></summary><div class="xo-goal-grid">${archived.map(goal=>goalCard(goal)).join('')}</div></details>` : ''}`;
  }
  function render(force = false) {
    if (!mounted || !currentState()) return;
    const active = document.querySelector('.page.active')?.id;
    const model = summary(), next = JSON.stringify(model)+JSON.stringify(data())+JSON.stringify(currentState()?.meta?.experiencePreferencesV1?.widgets)+active;
    const targetSignature = JSON.stringify(model.targets);
    if (targetSignature !== lastTargetsSignature) {
      lastTargetsSignature = targetSignature;
      if (typeof renderWater === 'function') renderWater();
      window.lockedOsRenderNutrition?.();
    }
    if (!['todayPage','goalsPage'].includes(active) && !force) return;
    if (!force && next === signature) return;
    // An open editor owns its fields even if another device refreshes in the background.
    if (!force && $('xoGoalDialog')?.open) return;
    signature = next;
    if (active === 'todayPage' || force) renderToday(model);
    if (active === 'goalsPage' || force) renderGoals(model);
  }
  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(()=>{renderQueued=false;render();});
  }
  function announce(message) {
    const region = $('xoOverviewStatus');
    if (region) region.textContent = message;
    if (typeof toast === 'function') toast(message);
  }
  function commit(change, message) {
    const source = currentState();
    if (!source || typeof saveState !== 'function') throw new Error('The app is still loading. Try again in a moment.');
    const previous = object(source.meta?.[KEY]) ? copy(source.meta[KEY]) : undefined;
    const draft = copy(data());
    draft.version = 1;
    if (!object(draft.goals)) draft.goals = {};
    change(draft);
    if (!object(source.meta)) source.meta = {};
    source.meta[KEY] = draft;
    let saved;
    try { saved = saveState(); }
    catch (error) {
      if (previous === undefined) delete source.meta[KEY]; else source.meta[KEY] = previous;
      throw error;
    }
    render(true);
    document.dispatchEvent(new CustomEvent('locked-os-goals-changed'));
    announce(saved === false ? 'Your change is in memory. Device storage is full; keep this tab open and use Sync now.' : message);
  }
  function checkVersion(current, original) {
    if (!current || current.updatedAt !== original.updatedAt) throw new Error('This goal changed elsewhere. Close and reopen it to use the latest version.');
  }
  function numberInput(value, name, min = -1000000000, max = 1000000000) {
    if (String(value).trim() === '') throw new Error(`Enter ${name.toLowerCase()}.`);
    const result = Number(value);
    if (!Number.isFinite(result) || result < min || result > max) throw new Error(`${name} is outside the allowed range.`);
    return result;
  }
  function openDialog(title, body, onSubmit, primary = 'Save goal') {
    init();
    const dialog = $('xoGoalDialog');
    if (!dialog) return;
    returnFocus = {element:document.activeElement, action:document.activeElement?.dataset?.xoAction, id:document.activeElement?.dataset?.id || ''};
    dialog.innerHTML = `<form id="xoGoalForm"><header class="xo-dialog-head"><h2 id="xoGoalDialogTitle">${escape(title)}</h2><button type="button" class="xo-icon-btn" data-xo-close aria-label="Close ${escape(title.toLowerCase())}">${icon('close')}</button></header><div class="xo-dialog-body">${body}<p id="xoGoalError" class="xo-error" role="alert"></p></div><footer class="xo-dialog-actions"><button type="button" class="xo-btn xo-btn-quiet" data-xo-close>Cancel</button><button type="submit" class="xo-btn xo-btn-primary">${escape(primary)}</button></footer></form>`;
    dialog.querySelectorAll('[data-xo-close]').forEach(button=>button.onclick=()=>dialog.close());
    $('xoGoalForm').addEventListener('submit',event=>{
      event.preventDefault();
      try { onSubmit(); dialog.close(); }
      catch (error) { $('xoGoalError').textContent=error.message || 'Could not save. Try again.'; }
    });
    dialog.showModal();
    dialog.querySelector('input, select, textarea')?.focus();
  }
  function openGoal(id = '') {
    const found = id ? getGoal(id) : null;
    if (id && !found) return;
    const original = found ? copy(found) : null;
    openDialog(original ? 'Edit goal' : 'New goal',`
      <label class="xo-form-field">Goal<input id="xoGoalTitle" required maxlength="80" placeholder="e.g. Read 12 books" value="${escape(original?.title || '')}"></label>
      <div class="xo-form-grid"><label class="xo-form-field">Starting value<input id="xoGoalStart" type="number" step="any" required value="${escape(original?.start ?? 0)}"></label><label class="xo-form-field">Current value<input id="xoGoalCurrent" type="number" step="any" required value="${escape(original?.current ?? 0)}"></label><label class="xo-form-field">Target<input id="xoGoalTarget" type="number" step="any" required placeholder="12" value="${escape(original?.target ?? '')}"></label><label class="xo-form-field">Unit <span class="xo-optional">optional</span><input id="xoGoalUnit" maxlength="24" placeholder="books, lb, sessions" value="${escape(original?.unit || '')}"></label></div>
      <label class="xo-form-field">Target date <span class="xo-optional">optional</span><input id="xoGoalDeadline" type="date" value="${escape(original?.deadline || '')}"></label>`,()=>{
      const title = $('xoGoalTitle').value.trim().slice(0,80);
      if (!title) throw new Error('Give your goal a name.');
      const start = numberInput($('xoGoalStart').value,'Starting value'), current = numberInput($('xoGoalCurrent').value,'Current value'), target = numberInput($('xoGoalTarget').value,'Target');
      if (start === target) throw new Error('Your target must be different from your starting value.');
      const deadline = $('xoGoalDeadline').value;
      if (deadline && !validDay(deadline)) throw new Error('Choose a valid target date.');
      const unit = $('xoGoalUnit').value.trim().slice(0,24), timestamp = now();
      const goalId = original?.id || `goal-${typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
      commit(draft=>{
        if (original) checkVersion(draft.goals[goalId],original);
        draft.goals[goalId] = {...(original || {}),id:goalId,title,start,current,target,unit,deadline,order:original?.order ?? Math.max(-1,...allGoals().map(goal=>finite(goal.order)))+1,createdAt:original?.createdAt || timestamp,updatedAt:timestamp};
      },original ? 'Goal updated.' : 'Goal added.');
    });
  }
  function openProgress(id) {
    const found = getGoal(id);
    if (!found || found.archivedAt || found.paused) return;
    const original = copy(found);
    openDialog('Update progress',`<p class="xo-dialog-context">${escape(original.title)}</p><label class="xo-form-field">Current value${original.unit ? ` (${escape(original.unit)})` : ''}<input id="xoGoalProgressValue" type="number" step="any" required value="${escape(original.current)}"></label><p class="xo-muted">Target: ${format(original.target)}${original.unit ? ` ${escape(original.unit)}` : ''}</p>`,()=>{
      const value = numberInput($('xoGoalProgressValue').value,'Current value');
      commit(draft=>{
        const goal = draft.goals[id];
        checkVersion(goal,original);
        if (goal.archivedAt || goal.paused) throw new Error('Restore or resume this goal before updating it.');
        goal.current = value; goal.updatedAt = now();
      },'Progress updated.');
    },'Save progress');
  }
  function openTargets() {
    const original = targets();
    openDialog('Daily targets',`<div class="xo-form-grid"><label class="xo-form-field">Water (oz)<input id="xoTargetWater" type="number" min="1" max="240" step="any" required value="${original.water}"></label><label class="xo-form-field">Calories (kcal)<input id="xoTargetCalories" type="number" min="1" max="100000" step="any" required value="${original.calories}"></label><label class="xo-form-field">Protein (g)<input id="xoTargetProtein" type="number" min="1" max="10000" step="any" required value="${original.protein}"></label></div>`,()=>{
      const edited = {water:numberInput($('xoTargetWater').value,'Water target',1,240),calories:numberInput($('xoTargetCalories').value,'Calorie target',1,100000),protein:numberInput($('xoTargetProtein').value,'Protein target',1,10000)};
      const current = targets();
      if (Object.keys(edited).some(key=>current[key]!==original[key])) throw new Error('Targets changed elsewhere. Close and reopen this editor.');
      commit(draft=>{draft.targets={...edited,updatedAt:now()};},'Daily targets updated.');
      if (typeof renderWater === 'function') renderWater();
      window.lockedOsRenderNutrition?.();
    },'Save targets');
  }
  function changeGoal(id, action) {
    const current = getGoal(id);
    if (!current) return;
    commit(draft=>{
      const goal = draft.goals[id];
      if (!goal) throw new Error('This goal is no longer available.');
      if (action==='pause-goal') goal.paused=!goal.paused;
      if (action==='archive-goal') goal.archivedAt=now();
      // Keep an explicit value: an absent key can be recovered from an older
      // disk/cloud snapshot by the app's compatibility merge layers.
      if (action==='restore-goal') { goal.archivedAt=null; goal.paused=false; }
      goal.updatedAt=now();
    },action==='pause-goal' ? current.paused ? 'Goal resumed.' : 'Goal paused.' : action==='archive-goal' ? 'Goal archived. You can restore it below.' : 'Goal restored.');
  }
  function moveGoal(id, direction) {
    const active = allGoals().filter(goal=>!goal.archivedAt), at=active.findIndex(goal=>goal.id===id), to=at+direction;
    if (at<0 || to<0 || to>=active.length) return;
    [active[at],active[to]]=[active[to],active[at]];
    commit(draft=>{active.forEach((goal,index)=>{if(draft.goals[goal.id].order!==index){draft.goals[goal.id].order=index;draft.goals[goal.id].updatedAt=now();}});},'Goal order updated.');
  }
  function addWater() {
    // Reuse the existing water action so Undo and the normal sync path keep working.
    if (typeof lockedOsGoLooksToday === 'function') lockedOsGoLooksToday();
    const button = document.querySelector('#waterCard [data-water-add="16"]');
    if (!button) { navigate('looksPage'); return; }
    const before = finite(currentState()?.days?.[dayKey()]?.waterOz);
    button.click();
    const after = finite(currentState()?.days?.[dayKey()]?.waterOz);
    render(true);
    announce(after>before ? `${format(after)} oz logged today.` : 'Daily water log is at its maximum.');
  }
  function handleClick(event) {
    const button = event.target.closest?.('[data-xo-action]');
    if (!button || !button.closest('#todayPage, #goalsPage')) return;
    const action=button.dataset.xoAction,id=button.dataset.id;
    try {
      if (action==='routine') { if(typeof lockedOsGoLooksToday==='function')lockedOsGoLooksToday();navigate('looksPage'); }
      if (action==='training') openTrainingDate(dayKey());
      if (action==='training-date') openTrainingDate(button.dataset.date);
      if (action==='training-plan') { navigate('gymPage','workout');if(window.lockedOsWorkoutUpgrade?.openPlan)window.lockedOsWorkoutUpgrade.openPlan();else document.querySelector('[aria-label="Edit gym schedule"]')?.click(); }
      if (action==='nutrition') navigate('gymPage','nutrition');
      if (action==='goals') navigate('goalsPage');
      if (action==='new-goal') openGoal();
      if (action==='edit-goal') openGoal(id);
      if (action==='update-goal') openProgress(id);
      if (action==='targets') openTargets();
      if (['pause-goal','archive-goal','restore-goal'].includes(action)) changeGoal(id,action);
      if (action==='move-goal') moveGoal(id,Number(button.dataset.direction));
      if (action==='add-water') addWater();
      if (action==='customize') {
        if (window.lockedOsExperience?.openCustomize) window.lockedOsExperience.openCustomize();
        else if (window.lockedOsExperience?.customize) window.lockedOsExperience.customize();
        else navigate('adminPage');
      }
    } catch(error) { announce(error.message || 'Could not complete that change. Try again.'); }
  }
  function init() {
    if (mounted || !$('todayPage') || !$('goalsPage')) return;
    mounted=true;
    const dialog=document.createElement('dialog');
    dialog.id='xoGoalDialog';dialog.className='xo-dialog';dialog.setAttribute('aria-labelledby','xoGoalDialogTitle');
    dialog.addEventListener('close',()=>{
      dialog.replaceChildren();
      render(true);
      const replaced = returnFocus?.action ? [...document.querySelectorAll('.page.active [data-xo-action]')].find(button=>button.dataset.xoAction===returnFocus.action && (button.dataset.id || '')===returnFocus.id) : null;
      if (returnFocus?.element?.isConnected) returnFocus.element.focus({preventScroll:true});
      else if (replaced) replaced.focus({preventScroll:true});
      else {
        const heading=document.querySelector('.page.active h2');
        if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
      }
    });
    dialog.addEventListener('click',event=>{
      if(event.target!==dialog)return;
      const bounds=dialog.getBoundingClientRect();
      if(event.clientX<bounds.left || event.clientX>bounds.right || event.clientY<bounds.top || event.clientY>bounds.bottom)dialog.close();
    });
    document.body.append(dialog);
    const status=document.createElement('div');status.id='xoOverviewStatus';status.className='xo-sr-only';status.setAttribute('role','status');status.setAttribute('aria-live','polite');document.body.append(status);
    document.addEventListener('click',handleClick);
    for (const event of ['locked-os-day-changed','locked-os-workout-saved','locked-os-goals-changed','locked-os-state-changed','locked-os-page-changed']) document.addEventListener(event,queueRender);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)queueRender();});
    render(true);
  }

  window.lockedOsOverview = {init,render,targets,openGoal,openTargets,summary,goalProgress};
  document.addEventListener('locked-os-experience-ready',init);
})();
