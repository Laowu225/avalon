const sb=supabase.createClient(CFG.url,CFG.key);
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SIZES={5:[2,3,2,3,3],6:[2,3,4,3,4],7:[2,3,3,4,4],8:[3,4,4,5,5],9:[3,4,4,5,5],10:[3,4,4,5,5]};
const RN={merlin:'梅林 (Merlin)',percival:'派西维尔 (Percival)',loyal:'亚瑟的忠臣 (Loyal Servant of Arthur)',assassin:'刺客 (Assassin)',morgana:'莫甘娜 (Morgana)',mordred:'莫德雷德 (Mordred)',oberon:'奥伯伦 (Oberon)',minion:'莫德雷德的爪牙 (Minion of Mordred)'};
const isBad=r=>['assassin','morgana','mordred','oberon','minion'].includes(r);
const opts={percival:true,mordred:false,oberon:false};
let me=null,code=null,R=null,PL=[],MS=[],INFO=null,ALL=[],sel=new Set(),showRole=false,showAll=false,timer=null,poll=null;
const sv=k=>{try{return localStorage.getItem(k)||''}catch(e){return ''}};
const st=(k,v)=>{try{localStorage.setItem(k,v)}catch(e){}};
const nm=id=>{const p=PL.find(x=>x.user_id===id);return esc(p?p.name:'已离开 (Left)')};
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
  if(!R||R.phase==='lobby')INFO=null;if(!R||R.phase!=='over'){ALL=[];showAll=false}
  if(R&&R.phase!=='lobby'){const i=await sb.rpc('my_info',{p_code:code});INFO=i.data}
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
const endGame=()=>act('end_game');
async function viewRoles(){
  if(showAll){showAll=false;render();return}
  const {data,error}=await sb.rpc('reveal_roles',{p_code:code});
  if(error){alert(error.message);return}
  ALL=data||[];showAll=true;render();
}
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
let QN='';
function qfail(){
  if(!INFO||!isBad(INFO.role)){QN='好人只能选择成功 (Good players can only choose Success)';render();setTimeout(()=>{QN='';render()},2000);return}
  qvote('f');
}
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
  }).join('')+'</div>'+(n>=7?'<div class="mut" style="text-align:center">* 第 4 轮需要 2 张失败票 (Round 4 requires 2 fail votes)</div>':'');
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
  if(R.last_q)h+=`<div class="mut">上次任务 (Last Quest)：${R.last_q.fails?'失败 (Fail)':'成功 (Success)'}（${R.last_q.n} 人出任务 (players on quest)，${R.last_q.fails} 张失败票 (fail votes)）</div>`;
  return h;
}
function votelog(){
  const V=R.vote_log||[];
  if(!V.length)return'';
  return'<div class="card"><b>投票记录 (Vote History)</b>'+V.map((x,i)=>`<div style="margin-top:8px"><div>第 ${x.q+1} 轮任务 (Quest ${x.q+1}) · 队长 (Leader) ${nm(x.leader)} · <b style="color:var(--${x.ok?'good':'bad'})">${x.ok?'通过 (Approved)':'否决 (Rejected)'}</b></div><div class="mut">队伍 (Team)：${x.team.map(nm).join('、')}</div><div class="mut">${Object.keys(x.votes).map(id=>`${nm(id)}${x.votes[id]==='y'?'👍':'👎'}`).join(' ')}</div></div>`).join('')+'</div>';
}
function hist(){
  const H=R.history||[];
  if(!H.length)return'';
  return'<div class="card"><b>任务记录 (Quest History)</b>'+H.map((x,i)=>`<div style="margin-top:6px">第 ${i+1} 轮 (Round ${i+1})：<b style="color:var(--${x.r==='s'?'good':'bad'})">${x.r==='s'?'成功 (Success)':'失败 (Fail)'}</b>${x.fails?`（${x.fails} 张失败票 (fail votes)）`:''}<div class="mut">${x.team.map(nm).join('、')}</div></div>`).join('')+'</div>';
}
const CARD={
  merlin:['#2c4a8a','#14234d','梅林','Merlin',1,'<path d="M100 40 L140 150 H60 Z" fill="#e8c96a"/><ellipse cx="100" cy="152" rx="56" ry="10" fill="#e8c96a"/><path d="M100 78 l5 11 12 1-9 8 3 12-11-6-11 6 3-12-9-8 12-1z" fill="#2c4a8a"/>'],
  percival:['#2a6a7a','#103540','派西维尔','Percival',1,'<path d="M100 40 L150 58 V105 C150 135 125 152 100 164 C75 152 50 135 50 105 V58 Z" fill="#e8c96a"/><path d="M100 62 V140 M72 92 H128" stroke="#2a6a7a" stroke-width="10"/>'],
  loyal:['#3d5fa8','#1a2c5c','亚瑟的忠臣','Loyal Servant',1,'<path d="M56 140 L50 70 L80 100 L100 62 L120 100 L150 70 L144 140 Z" fill="#e8c96a"/><rect x="56" y="140" width="88" height="14" fill="#d4a84a"/>'],
  assassin:['#7a1f25','#2b0a0d','刺客','Assassin',0,'<path d="M100 36 L112 120 H88 Z" fill="#cfd5dd"/><rect x="70" y="120" width="60" height="10" rx="3" fill="#d4a84a"/><rect x="95" y="130" width="10" height="34" fill="#8a5a14"/><circle cx="100" cy="170" r="7" fill="#d4a84a"/>'],
  morgana:['#5a2a6e','#220e2e','莫甘娜','Morgana',0,'<path d="M120 48 A56 56 0 1 0 120 160 A44 44 0 1 1 120 48 Z" fill="#e6d9ff"/><circle cx="140" cy="70" r="5" fill="#e6d9ff"/>'],
  mordred:['#4a1218','#14080a','莫德雷德','Mordred',0,'<path d="M52 142 L46 62 L76 96 L88 48 L100 92 L112 48 L124 96 L154 62 L148 142 Z" fill="#1a0f12" stroke="#e05a4f" stroke-width="4"/><circle cx="100" cy="112" r="9" fill="#e05a4f"/>'],
  oberon:['#6a3a1a','#25130a','奥伯伦','Oberon',0,'<path d="M36 105 Q100 40 164 105 Q100 170 36 105 Z" fill="#f3e3b0"/><circle cx="100" cy="105" r="26" fill="#3a1a1a"/><circle cx="100" cy="105" r="10" fill="#e05a4f"/>'],
  minion:['#6a2228','#1f0b0e','爪牙','Minion',0,'<path d="M100 40 C60 40 44 90 50 150 H150 C156 90 140 40 100 40 Z" fill="#2a1518"/><ellipse cx="100" cy="100" rx="30" ry="34" fill="#0d0708"/><circle cx="88" cy="96" r="5" fill="#e05a4f"/><circle cx="112" cy="96" r="5" fill="#e05a4f"/>']
};
function roleImg(r){
  const c=CARD[r];
  if(!c)return'';
  const svg=`<svg viewBox="0 0 200 280" style="display:block;width:100%;border-radius:14px;box-shadow:0 4px 14px rgba(0,0,0,.4)"><defs><linearGradient id="gc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c[0]}"/><stop offset="1" stop-color="${c[1]}"/></linearGradient></defs><rect x="4" y="4" width="192" height="272" rx="14" fill="url(#gc)" stroke="#d4a84a" stroke-width="4"/><rect x="14" y="14" width="172" height="252" rx="9" fill="none" stroke="#d4a84a" stroke-opacity=".6"/><text x="100" y="50" text-anchor="middle" font-size="${c[2].length>4?20:26}" font-weight="700" fill="#f3e3b0">${c[2]}</text><g transform="translate(0,40)">${c[5]}</g><text x="100" y="228" text-anchor="middle" font-size="16" fill="#f3e3b0">${c[3]}</text><text x="100" y="254" text-anchor="middle" font-size="13" fill="#d4a84a">${c[4]?'好人 Good':'坏人 Evil'}</text></svg>`;
  return`<div style="position:relative;width:170px;margin:10px auto">${svg}<img src="cards/${r}.png" alt="" onerror="this.remove()" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:14px"></div>`;
}
function roleCard(){
  if(!INFO)return'<div class="card mut">本局你是观战者 (You are a spectator this round)</div>';
  const r=INFO.role;
  let h='<div class="card"><button class="ghost" onclick="showRole=!showRole;render()">'+(showRole?'隐藏身份 (Hide Role)':'查看我的身份 (View My Role)')+'</button>';
  if(showRole){
    h+=`<div class="role ${isBad(r)?'bad':'good'}">${RN[r]}（${isBad(r)?'坏人 (Evil)':'好人 (Good)'}）</div>`;
    h+=roleImg(r);
    if(INFO.label)h+=`<div class="mut">${INFO.label}</div><div>${INFO.seen.map(nm).join('、')||'无 (None)'}</div>`;
    else if(r==='oberon')h+='<div class="mut">你不认识任何同伙，他们也不认识你 (You do not know any allies, and they do not know you)</div>';
    else h+='<div class="mut">你没有额外信息，靠推理 (You have no extra info; rely on deduction)</div>';
  }
  return h+'</div>';
}
function videos(){
  return'<div class="card"><b>等待时可以看看 (Watch while waiting)</b><div style="margin-top:8px">'
    +'<a href="https://www.youtube.com/results?search_query=阿瓦隆+桌游+教学" target="_blank" rel="noopener"><button class="ghost">YouTube：阿瓦隆教学 (Avalon Tutorial)</button></a>'
    +'<a href="https://www.youtube.com/results?search_query=The+Resistance+Avalon+gameplay" target="_blank" rel="noopener"><button class="ghost">YouTube：实战对局 (Gameplay)</button></a>'
    +'<a href="https://search.bilibili.com/all?keyword=阿瓦隆" target="_blank" rel="noopener"><button class="ghost">哔哩哔哩：阿瓦隆 (Bilibili: Avalon)</button></a>'
    +'</div></div>';
}
function panel(){
  const o=R.turn,inGame=o.includes(me.id),leader=o[R.leader],mine=PL.find(p=>p.user_id===me.id)||{};
  if(R.phase==='ready'){
    const done=PL.filter(p=>o.includes(p.user_id)&&p.ready).length;
    let h=`<div class="card"><b>确认身份阶段 (Confirm Role Phase)</b><div class="mut">请大家自行完成身份确认。已确认 (Confirmed) ${done}/${o.length}</div>`;
    if(inGame&&!mine.ready)h+='<button class="g" onclick="ready()">身份确认完毕 (Role Confirmed)</button>';
    else if(mine.ready)h+='<div>你已确认，等待其他玩家… (Confirmed, waiting for others...)</div>';
    return h+'</div>'+videos();
  }
  if(R.phase==='team'){
    const need=SIZES[o.length][R.q];
    if(leader===me.id)return`<div class="card"><b>你是队长 (You are the Leader)</b>，点上方名字选 ${need} 人出任务（可选自己） (tap names above to pick ${need} players for quest; self optional)<div><button ${sel.size===need?'':'disabled'} onclick="submitTeam()">提交队伍 (Submit Team)（${sel.size}/${need}）</button></div></div>`;
    return`<div class="card">等待 ${nm(leader)} 选 ${need} 人组队 · 已连续否决 (Consecutive rejections) ${R.rej}/5 (Waiting for ${nm(leader)} to pick ${need} players)</div>`;
  }
  if(R.phase==='vote'){
    const done=PL.filter(p=>o.includes(p.user_id)&&p.voted).length;
    let h=`<div class="card"><b>投票：是否同意这支队伍？ (Vote: Do you approve this team?)</b><div class="mut">已投 (Voted) ${done}/${o.length}</div>`;
    if(inGame&&!mine.voted)h+='<button class="g" onclick="vote(&quot;y&quot;)">赞成 (Approve)</button><button class="b" onclick="vote(&quot;n&quot;)">反对 (Reject)</button>';
    else if(mine.voted)h+='<div>你已投票，等待其他玩家… (Voted, waiting for others...)</div>';
    return h+'</div>';
  }
  if(R.phase==='quest'){
    const done=PL.filter(p=>R.team.includes(p.user_id)&&p.qdone).length,on=R.team.includes(me.id);
    let h=`<div class="card"><b>任务进行中 (Quest in Progress)</b><div class="mut">已提交 (Submitted) ${done}/${R.team.length}</div>${QN?`<div class="mut">${QN}</div>`:''}`;
    if(on&&!mine.qdone){
      h+='<button class="g" onclick="qvote(&quot;s&quot;)">成功 (Success)</button>';
      h+='<button class="b" onclick="qfail()">失败 (Fail)</button>';
    }else if(on)h+='<div>你已提交 (Submitted)</div>';
    else h+='<div class="mut">等待队员提交 (Waiting for team members to submit)</div>';
    return h+'</div>';
  }
  if(R.phase==='assassin'){
    if(INFO&&INFO.role==='assassin')return'<div class="card"><b>好人三胜！刺客请选择你认为的梅林： (Good wins 3 quests! Assassin, choose who you think is Merlin:)</b><div class="chips" style="margin-top:8px">'+o.filter(id=>id!==me.id).map(id=>`<div class="chip" data-id="${esc(id)}" onclick="stab(this.dataset.id)">${nm(id)}</div>`).join('')+'</div></div>';
    return'<div class="card">好人完成了三次任务！等待刺客选择刺杀对象… (Good completed 3 quests! Waiting for Assassin to pick a target...)</div>';
  }
  if(R.phase==='over'){
    const good=R.winner==='good';
    let h=`<div class="card"><div class="role ${good?'good':'bad'}">${good?'好人阵营获胜 (Good Wins)':'坏人阵营获胜 (Evil Wins)'}</div>`;
    h+='<button class="ghost" onclick="viewRoles()">'+(showAll?'隐藏身份 (Hide Roles)':'查看身份 (View Roles)')+'</button>';
    if(R.host===me.id)h+='<button class="b" onclick="endGame()">结束游戏 (End Game)</button>';else h+='<div class="mut">等待房主结束游戏 (Waiting for host to end the game)</div>';
    if(showAll)h+=(R.target?`<div style="margin-top:8px">刺客刺杀了 (Assassin targeted) ${nm(R.target)}</div>`:'')+'<div style="margin-top:8px">'+o.map(id=>{const x=(ALL.find(a=>a.user_id===id)||{}).role;return`<div>${nm(id)}：<b style="color:var(--${isBad(x)?'bad':'good'})">${RN[x]||'?'}</b></div>`}).join('')+'</div>';
    return h+'</div>';
  }
  return'';
}
function lobby(){
  const n=PL.length,host=R.host===me.id;
  let h=`<div class="card"><b>玩家 (Players)（${n}）</b><div class="chips" style="margin-top:8px">`+PL.map(p=>`<div class="chip ${p.user_id===me.id?'me':''}">${esc(p.name)}${p.bot?' 🤖':''}${p.user_id===R.host?' ·房主 (Host)':''}${host&&p.bot?` <a data-id="${esc(p.user_id)}" onclick="rmBot(this.dataset.id)" style="color:var(--bad)">×</a>`:''}</div>`).join('')+'</div></div>';
  h+=`<div class="card"><div class="mut">我的昵称 (My Nickname)</div><div class="row"><input type="text" id="nn" maxlength="12" value="${esc(myName())}"><button onclick="rename()">修改 (Update)</button></div></div>`;
  if(host){
    h+=`<div class="card"><b>可选角色 (Optional Roles)</b>
<label><input type="checkbox" ${opts.percival?'checked':''} onchange="opts.percival=this.checked"> 派西维尔 + 莫甘娜 (Percival + Morgana)</label>
<label><input type="checkbox" ${opts.mordred?'checked':''} onchange="opts.mordred=this.checked"> 莫德雷德 (Mordred)</label>
<label><input type="checkbox" ${opts.oberon?'checked':''} onchange="opts.oberon=this.checked"> 奥伯伦 (Oberon)</label>
<div class="mut">梅林和刺客始终在场。需要 5–10 人。 (Merlin and Assassin are always in play. Requires 5–10 players.)</div>
<button ${n>=5&&n<=10?'':'disabled'} onclick="start()">开始游戏 (Start Game)</button><button class="ghost" onclick="addBot()">＋ 机器人 (Add Bot)</button></div>`;
  }else h+='<div class="card mut">等待房主开始游戏… (Waiting for host to start the game...)</div>';
  return h+'<button class="ghost" onclick="leave()">离开房间 (Leave Room)</button>';
}
function render(){
  const el=$('#main');
  if(!me){
    el.innerHTML='<h1>阿瓦隆 (Avalon)</h1><div class="card"><div class="mut">用 Google 账号登录后即可和朋友一起玩 (Sign in with Google to play with friends)</div><button onclick="login()">用 Google 登录 (Sign in with Google)</button></div>';
    return;
  }
  if(!code){
    const def=sv('nm')||(me.user_metadata&&me.user_metadata.full_name)||(me.email||'').split('@')[0]||'';
    el.innerHTML=`<h1>阿瓦隆 (Avalon)</h1><div class="card"><div class="mut">昵称（可以随时修改） (Nickname, changeable anytime)</div><input type="text" id="nm" maxlength="12" value="${esc(def)}"><div class="mut">房间码（朋友输入相同的即可进入） (Room code; friends enter the same code to join)</div><input type="text" id="rc" maxlength="6" value="${esc(sv('rc'))}"><button onclick="join()">进入房间 (Join Room)</button><button class="ghost" onclick="logout()">退出登录 (Sign Out)</button></div>`;
    return;
  }
  if(!R){el.innerHTML='<p class="mut">连接中… (Connecting...)</p>';return}
  const canEnd=R.phase!=='lobby'&&R.phase!=='over'&&R.host===me.id;
  let h=`<div class="row"><h1>阿瓦隆 (Avalon)</h1><div>${canEnd?'<button class="ghost b" onclick="endGame()">结束游戏 (End Game)</button>':''}<span class="code">${esc(code)}</span></div></div>`;
  if(R.phase==='lobby')h+=lobby();
  else h+=track()+chips()+lastInfo()+hist()+votelog()+roleCard()+panel();
  el.innerHTML=h;
}
init();
