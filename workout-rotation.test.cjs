const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Core = require('./workout-upgrade.js');

function makeControllerHarness() {
  // A lightweight DOM shell exercises the actual controller and renderer together.
  const ids=['gymPage','workoutStudio','wsPlanCount','wsLegsShortcut','wsWeek','wsSessionPane','wsHistoryPane','wsProgressPane','wsSessionDate','wsSessionTitle','wsDate','wsWorkout','wsSaveBar','wsEditExercises','wsSaveStatus','wsReviewDraft','wsRestoreDraft','wsSaveDraft','wsComplete','wsWorkoutBody'];
  const nodes=Object.fromEntries(ids.map(id=>[id,{id,dataset:{},classList:{add(){},toggle(){}},children:[],querySelector(){return this;},matches(){return false;},contains(){return false;}}]));
  const storage=new Map();
  const context={
    window:{confirm:()=>true},
    document:{readyState:'loading',activeElement:null,getElementById:id=>nodes[id]||null,querySelectorAll:()=>[],addEventListener(){}},
    state:{
      meta:{gymClean:{
        schedule:{Monday:'Arms',Thursday:Core.NAMES[0],Friday:Core.NAMES[1]},
        sessions:[{id:'prior',date:'2026-12-01',workout:'Arms',exercises:[{name:'Cable Crunch / Ab Machine',sets:[{weight:110,reps:9},{weight:100,reps:8}]}]}]
      }},
      days:{}
    },
    sessionStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
    getTodayKey:()=> '2026-12-08',setTimeout(){},console
  };
  vm.createContext(context);
  const source=fs.readFileSync(path.join(__dirname,'./workout-upgrade.js'),'utf8').replace('  function install() {', `
    window.__controllerTest = {
      select: function(date, initial) { selectedDate=date;form=Core.copy(initial);rememberDraft();render({force:true}); },
      click: handleClick,
      save: saveWorkout,
      current: function() { return Core.copy(form); }
    };
    function install() {`);
  vm.runInContext(source,context);
  const controller=context.window.__controllerTest;
  return {controller,context,nodes,storage};
}

const [chest,back,arms,legs]=Core.NAMES;
const split={Monday:arms,Tuesday:back,Thursday:chest,Friday:back};
const prior=[{date:'2026-12-11',workout:chest,completed:true}];
test('rotation crosses weekends without resetting on Monday',()=>{
  const plan=key=>Core.rotatingWorkout(key,'2026-12-14',split,prior);
  assert.deepEqual([14,15,16,17,18,19,20,21,22].map(d=>plan('2026-12-'+d)),[back,arms,'',chest,back,'','',arms,chest]);
  assert.equal(plan('2027-01-04'),back);
});
test('misses, drafts and legs do not advance the cycle, manual completions do',()=>{
  const log=[{date:'2026-12-14',workout:back,completed:false},...prior];
  const plan=()=>Core.rotatingWorkout('2026-12-15','2026-12-15',split,log);
  assert.equal(plan(),back);
  log[0].completed=true;
  assert.equal(plan(),arms);
  log[0].workout='Arms + Abs';
  assert.equal(plan(),chest);
  log[0].workout=legs;
  assert.equal(plan(),back);
  assert.equal(Core.rotatingWorkout('2026-12-15','2026-12-14',{...split,Tuesday:legs},prior),legs);
  assert.equal(Core.rotatingWorkout('2026-12-17','2026-12-14',{...split,Tuesday:legs},prior),arms);
});
test('checklist-only completions count and rest days stay free',()=>{
  const days={'2026-12-14':{done:['gym'],gymWorkout:back}};
  assert.equal(Core.rotatingWorkout('2026-12-15','2026-12-15',split,prior,days),arms);
  assert.equal(Core.rotatingWorkout('2026-12-16','2026-12-15',split,prior,days),'');
});
test('the session and week agree and saved logs survive toggling the rotation',()=>{
  const {context,nodes}=makeControllerHarness();
  context.getTodayKey=()=> '2026-12-14';
  context.state.meta.gymClean={schedule:split,sessions:prior};
  const studio=context.window.lockedOsWorkoutUpgrade;
  assert.equal(studio.workoutOn('2026-12-14'),arms);
  context.state.meta.workoutStudio={rotateUpper:true};
  studio.selectDate('2026-12-14');
  assert.equal(nodes.wsSessionTitle.textContent,back);
  assert.match(nodes.wsWeek.innerHTML,/Tuesday, Arms \+ Abs/);
  assert.equal(studio.summary().today,back);
  assert.equal(studio.workoutOn('2026-12-11'),chest);
  studio.selectDate('2026-12-21');
  assert.equal(nodes.wsSessionTitle.textContent,'Arms + Abs');
  assert.match(nodes.wsWeek.innerHTML,/Monday, Arms \+ Abs/);
});
