import test from 'node:test'
import assert from 'node:assert/strict'
import { clearNotifications, dismissNotification, flashError, flashGuardrail, flashMessage, flashPatternAlert, getNotifications, holdNotification, markNotificationsRead, NOTIFICATION_LIMIT, releaseNotification, TOAST_MS, setNotificationAccount, setNotificationContext } from './notifications.ts'
const data=new Map()
globalThis.localStorage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)}
test.beforeEach(()=>{setNotificationAccount(null);data.clear();setNotificationAccount('alice','test');clearNotifications()})
test.afterEach(()=>setNotificationAccount(null))
test('dismissal preserves timestamp, context and unread history',()=>{
  setNotificationContext({sessionId:'real-session',symbol:'BSESEN',mode:'real'})
  const before=Date.now();flashMessage('Positions timed out','error','Kotak');const entry=getNotifications().records[0]
  assert.ok(entry.lastAt>=before);assert.equal(entry.symbol,'BSESEN');assert.equal(entry.sessionId,'real-session')
  dismissNotification(entry.id);assert.deepEqual(getNotifications().visible,[]);assert.equal(getNotifications().records.length,1)
  markNotificationsRead();assert.equal(getNotifications().records[0].unread,false)
})
test('retry errors group without restarting dismissed flashes',()=>{
  flashMessage('Recovery blocked','error');const id=getNotifications().records[0].id;dismissNotification(id);flashMessage('Recovery blocked','error')
  assert.equal(getNotifications().records.length,1);assert.equal(getNotifications().records[0].count,2);assert.deepEqual(getNotifications().visible,[])
})
test('bounds history and pending errors to the same latest 100 records',()=>{
  for(let i=0;i<140;i++)flashMessage(`Failure ${i}`)
  assert.equal(getNotifications().records.length,NOTIFICATION_LIMIT);assert.equal(getNotifications().visible.length,100);assert.equal(getNotifications().records[0].message,'Failure 139')
})
test('restores account history without replay or cross-account/server leakage',()=>{
  flashMessage('Alice error');setNotificationAccount('bob','test');assert.equal(getNotifications().records.length,0)
  flashMessage('Bob error');setNotificationAccount('alice','test');assert.equal(getNotifications().records[0].message,'Alice error');assert.deepEqual(getNotifications().visible,[])
  setNotificationAccount('alice','other');assert.equal(getNotifications().records.length,0)
})
test('same text in separate sessions remains separate',()=>{
  setNotificationContext({sessionId:'a'});flashMessage('Error');setNotificationContext({sessionId:'b'});flashMessage('Error');assert.equal(getNotifications().records.length,2)
})
test('rejects malformed and expired persisted records',()=>{
  setNotificationAccount(null);data.set('tradematangi_notifications_v1:test:alice',JSON.stringify([{message:'invalid'},{id:'old',message:'old',level:'error',source:'test',firstAt:1,lastAt:1,count:1,unread:true}]))
  setNotificationAccount('alice','test');assert.deepEqual(getNotifications().records,[])
})
test('aborts are silent and API/panel reporting is not double-counted',()=>{
  const abort=new Error('Cancelled');abort.name='AbortError';flashError(abort);flashError(new DOMException('Cancelled','AbortError'));assert.equal(getNotifications().records.length,0)
  const error=new Error('Timeout');flashError(error,'Website request');flashError(error,'Order');flashError('Timeout','Order')
  assert.equal(getNotifications().records.length,1);assert.equal(getNotifications().records[0].count,1)
})
test('storage failure does not break notifications or switching',()=>{
  const original=localStorage.setItem;localStorage.setItem=()=>{throw new Error('Quota')}
  try{flashMessage('Local only');assert.equal(getNotifications().records.length,1);setNotificationAccount('bob','test');assert.equal(getNotifications().records.length,0)}finally{localStorage.setItem=original}
})


test('only errors become toasts, while all message levels remain in history',()=>{
  for(const level of ['info','success','warning','error'])flashMessage(level,level)
  const state=getNotifications()
  assert.equal(state.records.length,4)
  assert.deepEqual(state.visible,[state.records.find(n=>n.level==='error').id])
})
test('every error toast has its own five seconds, with no queue wait', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  flashMessage('First error');const first=getNotifications().visible[0]
  t.mock.timers.tick(3000)
  flashMessage('Second error');const second=getNotifications().visible[1]
  assert.equal(getNotifications().visible.length,2)
  t.mock.timers.tick(TOAST_MS-3000);assert.deepEqual(getNotifications().visible,[second])
  assert.equal(getNotifications().records.find(n=>n.id===first).message,'First error')
  t.mock.timers.tick(3000);assert.deepEqual(getNotifications().visible,[])
  assert.equal(getNotifications().records.length,2)
})
test('a repeat while its toast is up only counts; after the toast is gone and the error was quiet it shows again', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  flashMessage('Repeated');flashMessage('Next')
  t.mock.timers.tick(3000);flashMessage('Repeated')
  assert.equal(getNotifications().records.find(n=>n.message==='Repeated').count,2)
  assert.equal(getNotifications().visible.length,2)
  t.mock.timers.tick(2000) // Next is gone at 5 s; Repeated was refreshed at 3 s and its toast also ended at 5 s
  assert.deepEqual(getNotifications().visible,[])
  flashMessage('Repeated');assert.deepEqual(getNotifications().visible,[]) // too soon after the last occurrence
  t.mock.timers.tick(10_000);flashMessage('Repeated')
  assert.equal(getNotifications().visible.length,1);assert.equal(getNotifications().records.find(n=>n.message==='Repeated').count,4)
})
test('dismissal removes one toast and clearing cancels every pending one', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  flashMessage('First');flashMessage('Second')
  const first=getNotifications().visible[0],second=getNotifications().visible[1]
  dismissNotification(first);assert.deepEqual(getNotifications().visible,[second])
  clearNotifications();t.mock.timers.tick(20000)
  assert.deepEqual(getNotifications(),{records:[],visible:[]})
})
test('the pointer over a toast holds it and releasing gives it a fresh five seconds', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  flashMessage('Held');const id=getNotifications().visible[0]
  t.mock.timers.tick(4000);holdNotification(id);t.mock.timers.tick(60_000)
  assert.deepEqual(getNotifications().visible,[id])
  releaseNotification(id);t.mock.timers.tick(TOAST_MS-1);assert.deepEqual(getNotifications().visible,[id])
  t.mock.timers.tick(1);assert.deepEqual(getNotifications().visible,[])
})
test('a guardrail block is an error toast named for what happened', ()=>{
  flashGuardrail('BLOCK','Trading blocked for 3 bars');flashGuardrail('COOLDOWN','Cooling down')
  const state=getNotifications()
  assert.equal(state.visible.length,2)
  assert.deepEqual(state.records.map(n=>[n.source,n.message]).reverse(),[['GuardRails','Trading Paused · Trading blocked for 3 bars'],['GuardRails','Cooldown Active · Cooling down']])
})
test('the Block Rectangle, BAN Averaging and bar lock refusals read like guardrail toasts on a generic error path', ()=>{
  flashError(new Error('GUARDRAIL:RECTANGLE: orders are blocked until a bar closes outside the box'),'Orders')
  flashError(new Error('GUARDRAIL:AVERAGING: no adding to a losing CE trade'),'Orders')
  flashError(new Error('GUARDRAIL:BARLOCK: waiting for a bear bar'),'Orders')
  const messages=getNotifications().records.map(n=>n.message)
  assert.ok(messages.includes('Block Rectangle · orders are blocked until a bar closes outside the box'))
  assert.ok(messages.includes('BAN Averaging · no adding to a losing CE trade'))
  assert.ok(messages.includes('Waiting for a Bar · waiting for a bear bar'))
})
test('account switch cancels the pending queue and restored history is silent', t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()})
  flashMessage('Alice one');flashMessage('Alice two');setNotificationAccount('bob','test')
  flashMessage('Bob one');t.mock.timers.tick(8000)
  assert.deepEqual(getNotifications().visible,[])
  assert.equal(getNotifications().records[0].message,'Bob one')
  setNotificationAccount('alice','test');assert.equal(getNotifications().records.length,2)
  assert.deepEqual(getNotifications().visible,[])
})
test('pattern alerts keep their details in history and only critical ones enter the error queue',()=>{
  for(const severity of ['info','warning','critical'])flashPatternAlert({title:severity,description:'detail',pattern:'Breakout',category:'level',trade_suggestion:'suggestion',severity})
  const state=getNotifications()
  assert.deepEqual(state.records.map(n=>n.level),['error','warning','info'])
  assert.match(state.records[0].message,/critical\nPattern: Breakout\nCategory: level\ndetail\nsuggestion/)
  assert.deepEqual(state.visible,[state.records[0].id])
})
