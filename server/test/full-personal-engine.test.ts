import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { createPersonalServer } from '../src/personal-http.ts'
import { createStore } from '../src/store.ts'
import { FakeExchange } from '../src/fake-exchange.ts'
import { createPersonalClient, personalRequest } from '../../app/src/personal-client.ts'
import { ACTION_TYPES, CONDITION_TYPES, TEMPLATES, type Action, type Condition, type Scope, type TriggerMode } from '../src/registry.ts'
import type { Order, Position, Proposal, ServerState } from '../src/types.ts'

const KEY='fixture-full-engine-key'
const SECRET='fixture-local-only-key'
const SYMBOL='ETHUSDT'
const basePosition:Position={symbol:SYMBOL,side:'Buy',size:1,entryPrice:100,markPrice:120,liqPrice:80,unrealisedPnl:20,stopLoss:90,takeProfit:0,positionIM:10,leverage:10,isolated:true,positionIdx:0,openedAt:1_800_000_000_000-60_000}
const baseOrder:Order={orderId:'fixture-order',orderLinkId:'existing',symbol:SYMBOL,side:'Buy',orderType:'Limit',price:90,qty:1,leavesQty:1,reduceOnly:false,stopOrderType:'',triggerBy:'',triggerPrice:0,positionIdx:0,status:'New',createdAt:1_800_000_000_000-3600000}
const profit:Condition={id:'c1',type:'PROFIT',unit:'USDT',threshold:'10'}
const px:Condition={id:'c1',type:'PRICE',source:'LAST',operator:'GTE',threshold:'110'}
const all:Scope={type:'ALL_POSITIONS'}
type Scenario={action:Action;condition:Condition;scope:Scope;flat?:boolean;noStop?:boolean;expected:string[];label?:string;trigger?:TriggerMode;prepare?:(ex:FakeExchange,now:number)=>void;advance?:(ex:FakeExchange,now:number)=>void}
const scenarios:Scenario[]=[
 {action:{type:'CLOSE_POSITION',percent:'50'},condition:profit,scope:all,expected:['/v5/order/create']},
 {action:{type:'MOVE_SL',target:{kind:'ENTRY_OFFSET',percent:'0'}},condition:profit,scope:all,expected:['/v5/position/trading-stop']},
 {action:{type:'SET_SL',target:{kind:'ENTRY_OFFSET',percent:'-5'}},condition:profit,scope:all,noStop:true,expected:['/v5/position/trading-stop']},
 {action:{type:'SET_TP',target:{kind:'ENTRY_OFFSET',percent:'30'}},condition:profit,scope:all,expected:['/v5/position/trading-stop']},
 {action:{type:'ADD_MARGIN',amount:'5',unit:'USDT'},condition:profit,scope:all,expected:['/v5/position/add-margin']},
 {action:{type:'OPEN_LONG',sizes:['60'],leverages:['5']},condition:px,scope:{type:'SYMBOL',symbol:SYMBOL},flat:true,expected:['/v5/position/set-leverage','/v5/order/create']},
 {action:{type:'OPEN_SHORT',sizes:['60'],leverages:['5']},condition:px,scope:{type:'SYMBOL',symbol:SYMBOL},flat:true,expected:['/v5/position/set-leverage','/v5/order/create']},
 {action:{type:'INCREASE_POSITION',notionalUsdt:'60'},condition:profit,scope:all,expected:['/v5/order/create']},
 {action:{type:'CANCEL_ORDER'},condition:{id:'c1',type:'ORDER_STALE',minutes:10},scope:{type:'ALL_ORDERS'},expected:['/v5/order/cancel']},
 {action:{type:'NOTIFY'},condition:profit,scope:all,expected:[]},
]
const notify={type:'NOTIFY'} as const
const symbolScope={type:'SYMBOL',symbol:SYMBOL} as const
const orderScope={type:'ALL_ORDERS'} as const
const fill=(ex:FakeExchange,now:number,partial=false,closed=false)=>{
 ex.fills.push({id:'fixture-exec',orderId:baseOrder.orderId,orderLinkId:baseOrder.orderLinkId,symbol:SYMBOL,side:closed?'Sell':'Buy',qty:partial?0.5:1,price:120,leavesQty:partial?0.5:0,time:now,...(closed?{closedBy:'SL' as const}:{})})
 ex.orders=partial?[{...baseOrder,leavesQty:0.5}]:[]
 if(closed) ex.list=[]
}
const conditionScenarios:Scenario[]=[
 {action:notify,condition:px,scope:symbolScope,expected:[]},
 {action:notify,condition:{id:'c1',type:'PRICE_CHANGE',source:'LAST',direction:'UP',percent:'5'},scope:all,expected:[],advance:ex=>{ex.prices[SYMBOL]=132;ex.setMark(SYMBOL,132)}},
 {action:notify,condition:profit,scope:all,expected:[]},
 {action:notify,condition:{id:'c1',type:'LOSS',unit:'USDT',threshold:'10'},scope:all,expected:[],prepare:ex=>{ex.list[0].entryPrice=140;ex.list[0].unrealisedPnl=-20}},
 {action:notify,condition:{id:'c1',type:'NEAR_LIQUIDATION',distancePct:'3'},scope:all,expected:[],prepare:ex=>{ex.list[0].liqPrice=117}},
 {action:notify,condition:{id:'c1',type:'NEAR_SL',distancePct:'3'},scope:all,expected:[],prepare:ex=>{ex.list[0].stopLoss=118}},
 {action:notify,condition:{id:'c1',type:'NEAR_TP',distancePct:'3'},scope:all,expected:[],prepare:ex=>{ex.list[0].takeProfit=122}},
 {action:notify,condition:{id:'c1',type:'ORDER_FILLED'},scope:orderScope,expected:[],trigger:'ON_EVENT',prepare:ex=>{ex.orders=[{...baseOrder}]},advance:(ex,now)=>fill(ex,now)},
 {action:notify,condition:{id:'c1',type:'ORDER_PARTIAL'},scope:orderScope,expected:[],trigger:'ON_EVENT',prepare:ex=>{ex.orders=[{...baseOrder}]},advance:(ex,now)=>fill(ex,now,true)},
 {action:notify,condition:{id:'c1',type:'VOLUME_SPIKE',windowSec:300,multiplier:'3'},scope:all,expected:[],prepare:(ex,now)=>{const m=Math.floor(now/60000)*60000;ex.candles[SYMBOL]=Array.from({length:70},(_,i)=>({start:m-(70-i)*60000,close:120,volume:i>=65?4000:1000}))}},
 {action:notify,condition:{id:'c1',type:'FUNDING',ratePct:'0.05',minutesBefore:30},scope:all,expected:[],prepare:(ex,now)=>{ex.funding[SYMBOL]={ratePct:0.06,at:now+20*60000}}},
 {action:notify,condition:{id:'c1',type:'ORDER_STALE',minutes:10},scope:orderScope,expected:[],prepare:ex=>{ex.orders=[{...baseOrder}]}},
 {action:notify,condition:{id:'c1',type:'POSITION_CLOSED',by:'SL'},scope:all,expected:[],trigger:'ON_EVENT',advance:(ex,now)=>fill(ex,now,false,true)},
]
test('full Personal HTTP engine executes the original action catalog through locally signed requests',async t=>{
 assert.deepEqual(scenarios.map(s=>s.action.type),[...ACTION_TYPES])
 assert.deepEqual(conditionScenarios.map(s=>s.condition.type),[...CONDITION_TYPES])
 for(const scenario of [...scenarios,...conditionScenarios.map(s=>({...s,label:'IF '+s.condition.type})),{...scenarios[0],label:'manual close without local grant'},{...scenarios[0],label:'Personal emergency pause after review'}]) await t.test(scenario.label??scenario.action.type,async t=>{
  let now=1_800_000_000_000
  const clock=()=>now
  const exchange=new FakeExchange()
  exchange.now=clock
  exchange.prices[SYMBOL]=120
  exchange.list=scenario.flat?[]:[{...basePosition,...(scenario.noStop?{stopLoss:0}:{})}]
  exchange.orders=scenario.action.type==='CANCEL_ORDER'?[{...baseOrder}]:[]
  scenario.prepare?.(exchange,now)
  const journal=createStore(':memory:',clock)
  let writes:string[]=[]
  let cancelledId: string | null = null
  let cancellationVisible = false
  let personalTrading = true
  const ret=(result:unknown)=>Response.json({retCode:0,result})
  const page=(list:unknown[])=>ret({category:'linear',list,nextPageCursor:''})
  const relay=createPersonalServer({store:journal,clock,fullEngine:true,personalWritesEnabled:()=>personalTrading,market:exchange,ownerStore:()=>createStore(':memory:',clock),
   async transmit(req){
    assert.equal(req.url.origin,'https://api-testnet.bybit.com')
    const headers=req.headers, payload=req.body??req.url.search.slice(1)
    assert.equal(headers['X-BAPI-API-KEY'],KEY)
    assert.equal(headers['X-BAPI-SIGN'],createHmac('sha256',SECRET).update(headers['X-BAPI-TIMESTAMP']+KEY+headers['X-BAPI-RECV-WINDOW']+payload).digest('hex'))
    const path=req.url.pathname
    if(req.method==='POST'){
     writes.push(path)
     const b=JSON.parse(payload),symbol=b.symbol as string,idx=Number(b.positionIdx)
     assert.equal(symbol,SYMBOL)
     switch(path){
      case '/v5/position/set-leverage':await exchange.setLeverage(symbol,Number(b.buyLeverage));return ret({})
      case '/v5/position/trading-stop':if(b.stopLoss) await exchange.setStop(symbol,idx,Number(b.stopLoss));else await exchange.setTakeProfit(symbol,idx,Number(b.takeProfit));return ret({})
      case '/v5/position/add-margin':await exchange.addMargin(symbol,idx,Number(b.margin));return ret({})
      case '/v5/order/cancel':await exchange.cancelOrder(symbol,b.orderId);cancelledId=b.orderId;return ret({orderId:b.orderId})
      case '/v5/order/create':return ret({...await exchange.placeOrder({symbol,positionIdx:idx,side:b.side,qty:b.qty,reduceOnly:b.reduceOnly,orderLinkId:b.orderLinkId,
       ...(b.stopLoss&&{stopLoss:Number(b.stopLoss)}),...(b.takeProfit&&{takeProfit:Number(b.takeProfit)})}),orderLinkId:b.orderLinkId})
      default:assert.fail('Unexpected write '+path)
     }
    }
    switch(path){
     case '/v5/user/query-api':return ret({apiKey:KEY,userID:12345,readOnly:0,type:1,expiredAt:'1970-01-01T00:00:00Z',permissions:{ContractTrade:['Order','Position']}})
     case '/v5/account/info':return ret({unifiedMarginStatus:5,marginMode:'ISOLATED_MARGIN',isMasterTrader:false})
     case '/v5/account/wallet-balance':return ret({list:[{accountType:'UNIFIED',totalEquity:'',totalAvailableBalance:'',coin:[{coin:'USDT',equity:String(exchange.equity),walletBalance:String(exchange.equity),totalPositionIM:'1500',totalOrderIM:'200',locked:'200',bonus:'100'}]}]})
     case '/v5/position/list':{
      const symbol=req.url.searchParams.get('symbol')
      const rows=exchange.list.filter(p=>!symbol||p.symbol===symbol).map(p=>({symbol:p.symbol,side:p.side,size:String(p.size),avgPrice:String(p.entryPrice),markPrice:String(p.markPrice),liqPrice:String(p.liqPrice),unrealisedPnl:String(p.unrealisedPnl),stopLoss:String(p.stopLoss),takeProfit:String(p.takeProfit),positionIM:String(p.positionIM),leverage:String(p.leverage),positionIdx:p.positionIdx,updatedTime:String(p.openedAt)}))
      return page(rows.length||!symbol?rows:[{symbol,size:'0',positionIdx:0,leverage:'10'}])
     }
     case '/v5/order/realtime':case '/v5/order/history':{
      const id=req.url.searchParams.get('orderId')??req.url.searchParams.get('orderLinkId')
      if(id && id===cancelledId)return page([{orderId:id,orderStatus:cancellationVisible?'Cancelled':'New',cumExecQty:'0',avgPrice:'0'}])
      if(id){const p=exchange.placed.get(id);return page(p?[{orderId:p.orderId,orderStatus:p.status,cumExecQty:String(p.cumExecQty),avgPrice:String(p.avgPrice)}]:[])}
      return page(exchange.orders.map(o=>({...o,orderStatus:o.status,createdTime:String(o.createdAt)})))
     }
     case '/v5/execution/list':return page(exchange.fills.map(f=>({execId:f.id,orderId:f.orderId,orderLinkId:f.orderLinkId,symbol:f.symbol,side:f.side,execQty:String(f.qty),execPrice:String(f.price),leavesQty:String(f.leavesQty),execTime:String(f.time),...(f.closedBy==='SL'?{stopOrderType:'StopLoss'}:{})})))
     default:assert.fail('Unexpected read '+path)
    }
   }
  })
  await new Promise<void>(resolve=>relay.listen(0,'127.0.0.1',resolve))
  const address=relay.address()
  assert.ok(address&&typeof address==='object')
  const origin='http://127.0.0.1:'+address.port
  let token=''
  let foreground=true
  const client=createPersonalClient({now:clock,request:personalRequest(origin),foreground:()=>foreground,changed(){},sessionChanged(s){token=s?.token??''}})
  t.after(()=>{relay.closeAllConnections();relay.close();journal.close()})
  await client.connect(KEY,SECRET)
  assert.equal(client.state.snapshot?.fullEngine,true)
  const timer=setInterval(()=>void client.serviceEngine(),10)
  t.after(()=>clearInterval(timer))
  async function owner<T>(path:string,data?:object,method=data?'POST':'GET'):Promise<T>{
   const r=await fetch(origin+'/api/v1/owner'+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(data&&{body:JSON.stringify(data)})})
   const text=await r.text()
   assert.ok(!text.includes(SECRET))
   assert.ok(r.ok,text)
   return JSON.parse(text) as T
  }
  if(scenario.label==='manual close without local grant'){
    for(const rule of await owner<{id:string;version:number;enabled:boolean;voicePhrase?:string}[]>('/shortcuts')) if(rule.enabled&&!rule.voicePhrase) await owner('/shortcuts/'+rule.id+'/pause',{version:rule.version})
    const state=await owner<ServerState>('/state?client=lens')
    assert.ok(state.positions.length)
    const manual=await owner<{ok:boolean;message:string}>('/command',{command:'close',position:{symbol:SYMBOL,positionIdx:0}})
    assert.equal(manual.ok,true,manual.message)
    const card=(await owner<ServerState>('/state?client=lens')).card!
    assert.ok(card)
    assert.equal(writes.length,0)
    const done=await owner<{ok:boolean;message:string}>('/proposals/'+card.id+'/confirm',{idempotencyKey:'unauthorized'})
    assert.equal(done.ok,false,done.message)
    assert.equal(writes.length,0)
    await client.disconnect()
    return
  }
  const templates=await owner<unknown[]>('/templates')
  assert.equal(templates.length,TEMPLATES.length)
  const catalog=await owner<{conditions:unknown[];actions:unknown[]}>('/catalog')
  assert.equal(catalog.conditions.length,CONDITION_TYPES.length)
  assert.equal(catalog.actions.length,ACTION_TYPES.length)
  for(const rule of await owner<{id:string;version:number;enabled:boolean}[]>('/shortcuts')) if(rule.enabled) await owner('/shortcuts/'+rule.id+'/pause',{version:rule.version})
  await owner('/shortcuts',{name:'Fixture '+scenario.action.type,scope:scenario.scope,conditions:{logic:'ALL',items:[scenario.condition]},
    action:scenario.action,trigger:{mode:scenario.trigger??(scenario.flat || scenario.action.type==='INCREASE_POSITION' ? 'ONCE' : 'ON_ENTRY')},delivery:{glasses:true,phone:true},enabled:true})
  let next=await owner<ServerState>('/state?client=lens')
  if(scenario.advance){now+=2500;scenario.advance(exchange,now);next=await owner<ServerState>('/state?client=lens')}
  assert.ok(next.card,JSON.stringify({error:next.error,history:await owner('/history')}))
  const card=next.card as Proposal
  assert.equal(card.simulated,false)
  assert.equal(writes.length,0,'no trade before a lens grant')
  if(scenario.action.type==='NOTIFY'){
   await owner('/proposals/'+card.id+'/dismiss',{by:'glasses'})
  }else{
   const confirm=()=>owner<{ok:boolean;executionId?:string;message:string;status?:string}>('/proposals/'+card.id+'/confirm',{idempotencyKey:'lens:'+card.id})
   if(scenario.label==='Personal emergency pause after review') personalTrading=false
   const done=await client.confirmEngine(card,confirm)
   if(scenario.label==='Personal emergency pause after review'){
    assert.equal(done.ok,false,done.message)
    assert.equal(writes.length,0)
    await client.disconnect()
    return
   }
   assert.equal(done.ok,true,done.message)
   assert.ok(done.executionId)
   if(scenario.action.type==='CANCEL_ORDER'){
    assert.equal(done.status,'ACKNOWLEDGED')
    now+=2500
    await owner('/state?client=lens')
    assert.equal((await owner<{status:string}>('/executions/'+done.executionId)).status,'ACKNOWLEDGED')
    cancellationVisible=true
    now+=10000
    await owner('/state?client=lens')
    assert.equal((await owner<{status:string}>('/executions/'+done.executionId)).status,'APPLIED')
   }
   const again=await confirm()
   assert.equal(again.executionId,done.executionId)
  }
  assert.deepEqual(writes,scenario.expected)
  now+=2500
  await owner('/state?client=lens')
  const history=await owner<unknown[]>('/history')
  assert.ok(history.length>0)
  foreground=false
  await client.disconnect()
 })
})
