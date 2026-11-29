const sb=supabase.createClient(CFG.url,CFG.key);
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SIZES={5:[2,3,2,3,3],6:[2,3,4,3,4],7:[2,3,3,4,4],8:[3,4,4,5,5],9:[3,4,4,5,5],10:[3,4,4,5,5]};
const RN={merlin:'梅林',percival:'派西维尔',loyal:'亚瑟的忠臣',assassin:'刺客',morgana:'莫甘娜',mordred:'莫德雷德',oberon:'奥伯伦',minion:'莫德雷德的爪牙'};
const isBad=r=>['assassin','morgana','mordred','oberon','minion'].includes(r);
const opts={percival:true,mordred:false,oberon:false};
let me=null,code=null,R=null,PL=[],MS=[],INFO=null,ALL=[],sel=new Set(),showRole=false,timer=null,poll=null;
const sv=k=>{try{return localStorage.getItem(k)||''}catch(e){return ''}};
const st=(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}};
const nm=id=>{const p=PL.find(x=>x.user_id===id);return esc(p?p.name:'已离开')};
const myName=()=>{const p=PL.find(x=>x.user_id===me.id);return p?p.name:sv('nm')};

async function init(){
  const {data}=await sb.auth.getSession();
  me=data.session?data.session.user:null;
  sb.auth.onAuthStateChange((e,s)=>{const u=s?s.user:null;if((u&&u.id)!==(me&&me.id)){me=u;render()}});
  render();
}
async function login(){
  await sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.origin+location.pathname}});
}
async function logout(){
  await sb.auth.signOut();
  location.reload();
}
async function join(){
  const name=$('#nm').value.trim().slice(0,12),c=$('#rc').value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
  if(!name||c.length<2)return;
  st('nm',name);st('rc',c);
  const {error}=await sb.rpc('join_room',{p_code:c,p_name:name});
  if(error){alert(error.message);return}
  code=c;
  sb.channel('r-'+code)
    .on('postgres_changes',{event:'*',schema:'public',table:'rooms',filter:'code=eq.'+code},kick)
    .on('postgres_changes',{event:'*',schema:'public',table:'players',filter:'room=eq.'+code},kick)
    .on('postgres_changes',{event:'*',schema:'public',table:'chat',filter:'room=eq.'+code},kick)
    .subscribe();
  poll=setInterval(refresh,6000);
  $('#chat').hidden=false;
  refresh();
}
const kick=()=>{clearTimeout(timer);timer=setTimeout(refresh,120)};

async function refresh(){
  if(!code)return;
  const [r,p,c]=await Promise.all([
    sb.from('rooms').select('*').eq('code',code).maybeSingle(),
    sb.from('players').select('*').eq('room',code),
    sb.from('chat').select('*').eq('room',code).order('id',{ascending:false}).limit(60)
  ]);
  R=r.data;PL=p.data||[];MS=(c.data||[]).reverse();
  INFO=null;ALL=[];
  if(R&&R.phase!=='lobby'){const i=await sb.rpc('my_info',{p_code:code});INFO=i.data}
  if(R&&R.phase==='over'){const ro=await sb.from('roles').select('*').eq('room',code);ALL=ro.data||[]}
  render();renderChat();botTick();
}
async function act(fn,args){
  const {error}=await sb.rpc(fn,Object.assign({p_code:code},args||{}));
  if(error)alert(error.message);
  refresh();
}
async function send(){
  const i=$('#ci'),body=i.value.trim().slice(0,100);
  if(!body||!code)return;
  i.value='';
  await sb.from('chat').insert({room:code,user_id:me.id,name:myName(),body});
  refresh();
}
async function clearChat(){await sb.from('chat').delete().eq('room',code);refresh()}
async function leave(){
  st('rc','');
  await sb.rpc('leave_room',{p_code:code});
  location.reload();
}
async function rename(){
  const name=$('#nn').value.trim().slice(0,12);
  if(!name)return;
  st('nm',name);
  await sb.rpc('join_room',{p_code:code,p_name:name});
  refresh();
}
const start=()=>act('start_game',{p_opts:opts});
const addBot=()=>act('add_bot');
const rmBot=id=>act('remove_bot',{p_id:id});
let botTimer=null;
function botTick(){
  if(botTimer||!R||R.host!==me.id||!PL.some(p=>p.bot))return;
  if(!['ready','team','vote','quest','assassin'].includes(R.phase))return;
  botTimer=setTimeout(async()=>{botTimer=null;await sb.rpc('bot_step',{p_code:code});refresh()},1500+Math.random()*2500);
}
const ready=()=>act('confirm_ready');
const vote=v=>act('cast_vote',{p_vote:v});
const qvote=v=>act('quest_vote',{p_v:v});
const stab=id=>act('assassinate',{p_target:id});
const again=()=>act('reset_room');
function tog(id){
  const need=SIZES[R.turn.length][R.q];
  if(sel.has(id))sel.delete(id);else if(sel.size<need)sel.add(id);
  render();
}
async function submitTeam(){const team=[...sel];sel.clear();await act('propose_team',{p_team:team})}

function renderChat(){
  const el=$('#msgs');
  if(!el)return;
  el.innerHTML=MS.map(m=>`<div><b>${esc(m.name)}</b>：${esc(m.body)}</div>`).join('');
  el.scrollTop=el.scrollHeight;
}

function track(){
  const n=R.turn.length||Math.min(Math.max(PL.length,5),10);
  const live=['team','vote','quest','ready'].includes(R.phase);
  return'<div class="track">'+SIZES[n].map((k,i)=>{
    const c=R.results[i]||(i===R.q&&live?'cur':'');
    return`<div class="q ${c}">${k}${i===3&&n>=7?'*':''}</div>`;
  }).join('')+'</div>'+(n>=7?'<div class="mut" style="text-align:center">* 第 4 轮需要 2 张失败票</div>':'');
}
function chips(){
  const picking=R.phase==='team'&&R.turn[R.leader]===me.id;
  return'<div class="chips">'+R.turn.map((id,i)=>{
    const c=['chip'];
    if(i===R.leader)c.push('lead');
    if(R.team.includes(id)||(picking&&sel.has(id)))c.push('on');
    if(id===me.id)c.push('me');
    return`<div class="${c.join(' ')}" data-id="${esc(id)}" ${picking?'onclick="tog(this.dataset.id)"':''}>${i===R.leader?'👑 ':''}${nm(id)}</div>`;
  }).join('')+'</div>';
}
function lastInfo(){
  let h='';
  if(R.last_q)h+=`<div class="mut">上次任务：${R.last_q.fails?'失败':'成功'}（${R.last_q.n} 人出任务，${R.last_q.fails} 张失败票）</div>`;
  const ks=Object.keys(R.votes||{});
  if(ks.length&&R.phase!=='vote')h+='<div class="mut">上次投票：'+ks.map(id=>`${nm(id)}${R.votes[id]==='y'?'👍':'👎'}`).join(' ')+'</div>';
  return h;
}
function roleCard(){
  if(!INFO)return'<div class="card mut">本局你是观战者</div>';
  const r=INFO.role;
  let h='<div class="card"><button class="ghost" onclick="showRole=!showRole;render()">'+(showRole?'隐藏身份':'查看我的身份')+'</button>';
  if(showRole){
    h+=`<div class="role ${isBad(r)?'bad':'good'}">${RN[r]}（${isBad(r)?'坏人':'好人'}）</div>`;
    if(INFO.label)h+=`<div class="mut">${INFO.label}</div><div>${INFO.seen.map(nm).join('、')||'无'}</div>`;
    else if(r==='oberon')h+='<div class="mut">你不认识任何同伙，他们也不认识你</div>';
    else h+='<div class="mut">你没有额外信息，靠推理</div>';
  }
  return h+'</div>';
}
function videos(){
  return'<div class="card"><b>等待时可以看看</b><div style="margin-top:8px">'
    +'<a href="https://www.youtube.com/results?search_query=阿瓦隆+桌游+教学" target="_blank" rel="noopener"><button class="ghost">YouTube：阿瓦隆教学</button></a>'
    +'<a href="https://www.youtube.com/results?search_query=The+Resistance+Avalon+gameplay" target="_blank" rel="noopener"><button class="ghost">YouTube：实战对局</button></a>'
    +'<a href="https://search.bilibili.com/all?keyword=阿瓦隆" target="_blank" rel="noopener"><button class="ghost">哔哩哔哩：阿瓦隆</button></a>'
    +'</div></div>';
}
function panel(){
  const o=R.turn,inGame=o.includes(me.id),leader=o[R.leader],mine=PL.find(p=>p.user_id===me.id)||{};
  if(R.phase==='ready'){
    const done=PL.filter(p=>o.includes(p.user_id)&&p.ready).length;
    let h=`<div class="card"><b>确认身份阶段</b><div class="mut">请大家自行完成身份确认。已确认 ${done}/${o.length}</div>`;
    if(inGame&&!mine.ready)h+='<button class="g" onclick="ready()">身份确认完毕</button>';
    else if(mine.ready)h+='<div>你已确认，等待其他玩家…</div>';
    return h+'</div>'+videos();
  }
  if(R.phase==='team'){
    const need=SIZES[o.length][R.q];
    if(leader===me.id)return`<div class="card"><b>你是队长</b>，点上方名字选 ${need} 人出任务（可选自己）<div><button ${sel.size===need?'':'disabled'} onclick="submitTeam()">提交队伍（${sel.size}/${need}）</button></div></div>`;
    return`<div class="card">等待 ${nm(leader)} 选 ${need} 人组队 · 已连续否决 ${R.rej}/5</div>`;
  }
  if(R.phase==='vote'){
    const done=PL.filter(p=>o.includes(p.user_id)&&p.voted).length;
    let h=`<div class="card"><b>投票：是否同意这支队伍？</b><div class="mut">已投 ${done}/${o.length}</div>`;
    if(inGame&&!mine.voted)h+='<button class="g" onclick="vote(\'y\')">赞成</button><button class="b" onclick="vote(\'n\')">反对</button>';
    else if(mine.voted)h+='<div>你已投票，等待其他玩家…</div>';
    return h+'</div>';
  }
  if(R.phase==='quest'){
    const done=PL.filter(p=>R.team.includes(p.user_id)&&p.qdone).length,on=R.team.includes(me.id);
    let h=`<div class="card"><b>任务进行中</b><div class="mut">已提交 ${done}/${R.team.length}</div>`;
    if(on&&!mine.qdone){
      h+='<button class="g" onclick="qvote(\'s\')">成功</button>';
      if(INFO&&isBad(INFO.role))h+='<button class="b" onclick="qvote(\'f\')">失败</button>';
    }else if(on)h+='<div>你已提交</div>';
    else h+='<div class="mut">等待队员提交</div>';
    return h+'</div>';
  }
  if(R.phase==='assassin'){
    if(INFO&&INFO.role==='assassin')return'<div class="card"><b>好人三胜！刺客请选择你认为的梅林：</b><div class="chips" style="margin-top:8px">'+o.filter(id=>id!==me.id).map(id=>`<div class="chip" data-id="${esc(id)}" onclick="stab(this.dataset.id)">${nm(id)}</div>`).join('')+'</div></div>';
    return'<div class="card">好人完成了三次任务！等待刺客选择刺杀对象…</div>';
  }
  if(R.phase==='over'){
    const good=R.winner==='good',rl=id=>(ALL.find(x=>x.user_id===id)||{}).role;
    let h=`<div class="card"><div class="role ${good?'good':'bad'}">${good?'好人阵营获胜':'坏人阵营获胜'}</div>`;
    if(R.target)h+=`<div>刺客刺杀了 ${nm(R.target)}（${RN[rl(R.target)]||'?'}）</div>`;
    h+='<div style="margin-top:8px">'+o.map(id=>`<div>${nm(id)}：<b style="color:var(--${isBad(rl(id))?'bad':'good'})">${RN[rl(id)]||'?'}</b></div>`).join('')+'</div>';
    if(R.host===me.id)h+='<button onclick="again()">再来一局</button>';
    return h+'</div>';
  }
  return'';
}
function lobby(){
  const n=PL.length,host=R.host===me.id;
  let h=`<div class="card"><b>玩家（${n}）</b><div class="chips" style="margin-top:8px">`+PL.map(p=>`<div class="chip ${p.user_id===me.id?'me':''}">${esc(p.name)}${p.bot?' 🤖':''}${p.user_id===R.host?' ·房主':''}${host&&p.bot?` <a data-id="${esc(p.user_id)}" onclick="rmBot(this.dataset.id)" style="color:var(--bad)">×</a>`:''}</div>`).join('')+'</div></div>';
  h+=`<div class="card"><div class="mut">我的昵称</div><div class="row"><input type="text" id="nn" maxlength="12" value="${esc(myName())}"><button onclick="rename()">修改</button></div></div>`;
  if(host){
    h+=`<div class="card"><b>可选角色</b>
<label><input type="checkbox" ${opts.percival?'checked':''} onchange="opts.percival=this.checked"> 派西维尔 + 莫甘娜</label>
<label><input type="checkbox" ${opts.mordred?'checked':''} onchange="opts.mordred=this.checked"> 莫德雷德</label>
<label><input type="checkbox" ${opts.oberon?'checked':''} onchange="opts.oberon=this.checked"> 奥伯伦</label>
<div class="mut">梅林和刺客始终在场。需要 5–10 人。</div>
<button ${n>=5&&n<=10?'':'disabled'} onclick="start()">开始游戏</button><button class="ghost" onclick="addBot()">＋ 机器人</button></div>`;
  }else h+='<div class="card mut">等待房主开始游戏…</div>';
  return h+'<button class="ghost" onclick="leave()">离开房间</button>';
}
function render(){
  const el=$('#main');
  if(!me){
    el.innerHTML='<h1>阿瓦隆</h1><div class="card"><div class="mut">用 Google 账号登录后即可和朋友一起玩</div><button onclick="login()">用 Google 登录</button></div>';
    return;
  }
  if(!code){
    const def=sv('nm')||(me.user_metadata&&me.user_metadata.full_name)||(me.email||'').split('@')[0]||'';
    el.innerHTML=`<h1>阿瓦隆</h1><div class="card"><div class="mut">昵称（可以随时修改）</div><input type="text" id="nm" maxlength="12" value="${esc(def)}"><div class="mut">房间码（朋友输入相同的即可进入）</div><input type="text" id="rc" maxlength="6" value="${esc(sv('rc'))}"><button onclick="join()">进入房间</button><button class="ghost" onclick="logout()">退出登录</button></div>`;
    return;
  }
  if(!R){el.innerHTML='<p class="mut">连接中…</p>';return}
  let h=`<div class="row"><h1>阿瓦隆</h1><div class="code">${esc(code)}</div></div>`;
  if(R.phase==='lobby')h+=lobby();
  else h+=track()+chips()+lastInfo()+roleCard()+panel();
  el.innerHTML=h;
}
init();
