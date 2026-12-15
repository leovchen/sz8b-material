/* 八上道法 · 材料问答题库（统编版 2024）
   结构：
     1  基础工具与全局数据
     2  数据懒加载（首屏只读 11KB 聚合数据）
     3  路由（hash + pushState + popstate + 刷新续做）
     4  首页 / 按课时 / 名校 / 外地 / 待复习
     5  题目卡片
     6  练习与结算
     7  搜索
     8  满分手册
     9  图片放大
*/
(function(){
'use strict';

/* ===================== 1 基础 ===================== */
var $=function(id){ return document.getElementById(id); };
var esc=function(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
};
var ALL=[];
var META=window.MMETA||{total:0,subs:0,chunks:0};
var MVER='d8d';   /* 数据片版本：更新题目后改这里，强制绕过旧缓存 */
var ML=window.MLESSON||{lessonNames:{},unitNames:{},lessons:{},points:{},units:{},l2u:{}};
var MG=window.MAGG||{};
var LS='sz8b_mat', LSS='sz8b_mat_sess', LSR='sz8b_mat_res';

/* ===================== 2 数据懒加载 =====================
   两级加载，避免一次性下载 1.78MB：
     mindex.js  精简索引（约 21KB gz）——列表页、分类、计数、搜索都只用它
     mc0..mcN   详情分片（每片约 20 组 / 26KB gz）——进入练习时按需拉，后台续载
   页面渲染不依赖全量数据，所以「正在载入题库」只在真正需要详情的瞬间出现。 */
var DATA_READY=false, _dataP=null;

/* 并行加载数据分片。
   注意：动态插入 <script> 默认按插入顺序串行下载执行（实测 5 片要 10s），
   所以这里用 fetch + 间接 eval 并行拉取，代码里只有 window.MD_n=[...] 赋值，安全。 */
function verURL(src){
  return src+(src.indexOf('?')>=0?'&':'?')+'v='+MVER;
}
function loadScript(src,tries){
  tries=tries||0;
  /* 首次走境内 CDN；失败重试回退同源，避免 jsDelivr 抖动导致题库全挂 */
  /* 首次 cdnUrl 已带 ?v；重试同源用 verURL 带版本，避免重复拼 v */
  var base=(tries===0&&window.cdnUrl)?window.cdnUrl(src):verURL(src);
  var url=base+(tries?(base.indexOf('?')<0?'?':'&')+'r='+tries:'');
  return fetch(url,{cache:'force-cache'}).then(function(r){
    if(!r.ok) throw new Error(r.status+' '+src);
    return r.text();
  }).then(function(code){
    /* 断网/网关错误时可能拿到 HTML 而不是 JS，直接执行会报难懂的
       "Unexpected token '<'"。这里先校验内容形态，给出可识别错误。 */
    if(!code || /^\s*</.test(code)) throw new Error('bad payload '+src);
    /* 用 new Function 在全局作用域执行，等价于 <script> */
    (new Function(code))();
  }).catch(function(e){
    if(tries<2) return loadScript(src,tries+1);
    throw e;
  });
}
function dataFiles(){
  var n=META.chunks||0, a=[];
  for(var j=0;j<n;j++) a.push('data/mc'+j+'.js');
  return a;
}
var INDEX=[], INDEX_READY=false, _indexP=null;
var _chunkP={}, LOADED={}, ALL_READY=false;

function loading(on,msg){
  var el=$('loading');
  if(!el) return;
  if(msg) $('loadingMsg').textContent=msg;
  el.classList.toggle('on',!!on);
}

/* 索引：所有页面渲染只需要它，21KB 基本瞬间到位 */
function ensureIndex(){
  if(INDEX_READY) return Promise.resolve(INDEX);
  if(window.MINDEX && window.MINDEX.length){      /* 页面 defer 引入，通常已就绪 */
    INDEX=window.MINDEX; INDEX_READY=true; enrichIndex();
    return Promise.resolve(INDEX);
  }
  if(_indexP) return _indexP;
  _indexP=loadScript('data/mindex.js').then(function(){
    INDEX=window.MINDEX||[];
    INDEX_READY=true;
    enrichIndex();
    return INDEX;
  }).catch(function(e){ _indexP=null; throw e; });
  return _indexP;
}

/* 全部数据是否已在内存（详情片全拉过） */
function dataReady(){ return ALL_READY; }

/* 索引里只存必要字段，单元/课时名与考点从课时数据（ML/MG）派生，避免索引重复存一份 */
function l2u(){ return (ML.l2u||{}); }
function enrichIndex(){
  var ln=ML.lessonNames||{}, un=ML.unitNames||{}, lmap=ML.l2u||{};
  function fill(r){
    if(r.__en) return r;
    var L=(r.lessons&&r.lessons[0])||r.lesson||0;
    if(L){
      r.lesson=L;
      r.lessonName=r.lessonName||ln[L]||'';
      var U=lmap[L];
      if(U!=null){
        r.unit=(r.unit!=null?r.unit:U);
        r.unitName=r.unitName||un[U]||'';
      }
    }
    if(r.point && !r.points) r.points=[r.point];
    r.__en=1;
    return r;
  }
  (INDEX||[]).forEach(fill);
  return INDEX;
}

/* 拉取指定 id 所在的分片；chunkSize 来自 meta，缺省 20 */
function ensureIds(ids){
  var cs=META.chunkSize||20;
  var need={}, jobs=[];
  (ids||[]).forEach(function(id){
    var ci=Math.floor((Number(id)-1)/cs);
    if(ci<0) return;
    need[ci]=1;
  });
  var files=dataFiles();
  if(!files.length){                       /* 兜底：老版本单文件 */
    return ensureData();
  }
  for(var k in need){
    jobs.push(loadChunk(Number(k)));
  }
  return Promise.all(jobs).then(function(){ return mergeChunks(); });
}
function loadChunk(ci){
  if(LOADED[ci]) return Promise.resolve();
  if(_chunkP[ci]) return _chunkP[ci];
  var f='data/mc'+ci+'.js';
  _chunkP[ci]=loadScript(f).then(function(){
    LOADED[ci]=1;
    return true;
  }).catch(function(e){ delete _chunkP[ci]; throw e; });
  return _chunkP[ci];
}
function mergeChunks(){
  var byId={};
  (ALL||[]).forEach(function(r){ byId[r.id]=r; });
  var n=META.chunks||0;
  for(var i=0;i<n;i++){
    var arr=window['MC_'+i];
    if(!arr) continue;
    for(var j=0;j<arr.length;j++) byId[arr[j].id]=arr[j];
  }
  ALL=Object.keys(byId).map(function(k){ return byId[k]; })
        .sort(function(a,b){ return a.id-b.id; });
  /* 只有全部片都在内存时才标记为全量，避免把部分数据当成完整题库 */
  var allLoaded=true;
  for(var k=0;k<n;k++){ if(!LOADED[k]){ allLoaded=false; break; } }
  if(allLoaded){ ALL_READY=true; DATA_READY=true; hudUpdate(); }
  return ALL;
}
/* 只为这一组题所需的分片做后台预取：比整库预取省得多 */
var _prefetchIds={};
function prefetchIds(ids){
  var cs=META.chunkSize||12, files=dataFiles();
  if(!files.length) return;
  var todo=[];
  (ids||[]).forEach(function(id){
    var ci=Math.floor((Number(id)-1)/cs);
    if(ci>=0 && !LOADED[ci] && !_prefetchIds[ci] && ci<files.length){ _prefetchIds[ci]=1; todo.push(ci); }
  });
  if(!todo.length) return;
  var idle=window.requestIdleCallback||function(fn){ setTimeout(fn,600); };
  var next=0, running=0, MAX=3;
  function pump(){
    while(running<MAX && next<todo.length){
      var ci=todo[next++]; running++;
      (function(idx){
        loadScript('data/mc'+idx+'.js').then(function(){
          if(window['MC_'+idx]) LOADED[idx]=1;
        }).catch(function(){ delete _prefetchIds[idx]; }).then(function(){
          running--; pump();
        });
      })(ci);
    }
  }
  idle(pump);
}

/* 手册正文（hb.js 约 16KB）空闲预热：用户点"满分手册"时不用再等下载。
   只加载不渲染，失败静默，绝不影响首屏。 */
function warmHandbook(){
  /* 手册正文已在构建期静态写入 HTML，无需再预热下载 hb.js。保留空函数以免调用处报错。 */
  return;
}

/* 后台预取剩余分片：不显示遮罩、不阻塞，静默完成 */
var _prefetchStart=false;
function prefetchRest(){
  if(_prefetchStart) return; _prefetchStart=true;
  var files=dataFiles(); if(!files.length) return;
  var idle=window.requestIdleCallback||function(fn){ setTimeout(fn,1200); };
  var next=0, running=0, MAX=4, finished=0;
  function pump(){
    while(running<MAX && next<files.length){
      var ci=next++;
      if(LOADED[ci]){ finished++; continue; }
      running++;
      (function(idx){
        loadScript('data/mc'+idx+'.js').then(function(){
          if(window['MC_'+idx]) LOADED[idx]=1;
        }).catch(function(){}).then(function(){
          running--; finished++;
          if(finished>=files.length){
            mergeChunks(); ALL_READY=DATA_READY=true; hudUpdate();
          }else pump();
        });
      })(ci);
    }
    if(!running && next>=files.length && finished>=files.length){
      mergeChunks(); ALL_READY=DATA_READY=true; hudUpdate();
    }
  }
  idle(pump);
}

/* ensureData：需要全量内容时用（搜索、相似题跳转兜底等） */
function ensureData(opt){
  opt=opt||{};
  if(ALL_READY && ALL.length) return Promise.resolve(ALL);
  if(_dataP) return _dataP;
  var files=dataFiles();
  if(!files.length) return Promise.reject(new Error('nofile'));
  if(!opt.silent) loading(true,'正在载入题库…');
  var done=0;
  _dataP=Promise.all(files.map(function(f,idx){
    if(LOADED[idx]){ done++; return Promise.resolve(); }
    return loadScript(f).then(function(){
      if(window['MC_'+idx]) LOADED[idx]=1;
      done++;
      if(!opt.silent && files.length>1 && done<files.length){
        loading(true,'正在载入题库 '+done+'/'+files.length+'…');
      }
    });
  })).then(function(){
    ALL_READY=true;
    ALL=mergeChunks();
    DATA_READY=true;
    if(!opt.silent) loading(false);
    if(!ALL.length) throw new Error('empty');
    hudUpdate();
    return ALL;
  }).catch(function(e){
    loading(false);
    _dataP=null;
    if(!opt.silent) toast('题库载入失败，请检查网络后刷新');
    throw e;
  });
  return _dataP;
}
/* withData：先把索引备好再执行，绝大多数页面（列表/分类/搜索摘要）够用 */
function withData(fn){
  ensureIndex().then(function(){ fn(); }).catch(function(){ toast('题库索引载入失败，请刷新'); });
}
/* withFull：需要完整题目内容（题干、材料、答案）时用 */
function withFull(fn){
  if(ALL_READY && ALL.length){ fn(); return; }
  ensureData().then(function(){ fn(); }).catch(function(){});
}

function toast(msg){
  var t=$('toast');
  if(!t) return;
  t.textContent=msg;
  t.classList.add('on');
  clearTimeout(t._tm);
  t._tm=setTimeout(function(){ t.classList.remove('on'); },2400);
}

/* ===================== 3 路由 ===================== */
var VALID={home:1,points:1,schools:1,cities:1,marks:1,search:1,handbook:1,quiz:1,result:1};
var NAVMAP={home:'nv-home',points:'nv-points',search:'nv-search',handbook:'nv-hb'};
var CUR='home';

function routeFromHash(){
  var h=(location.hash||'').replace(/^#\/?/,'').split('?')[0];
  return VALID[h]?h:'home';
}
function paint(name){
  if(!VALID[name]) name='home';
  CUR=name;
  var pages=document.querySelectorAll('.page');
  for(var i=0;i<pages.length;i++) pages[i].classList.remove('on');
  var p=$('page-'+name);
  if(p) p.classList.add('on');
  var nvs=document.querySelectorAll('.nv');
  for(var j=0;j<nvs.length;j++) nvs[j].classList.remove('on');
  if(NAVMAP[name] && $(NAVMAP[name])) $(NAVMAP[name]).classList.add('on');
  window.scrollTo(0,0);
  enter(name);
}
function go(name,opt){
  opt=opt||{};
  paint(name);
  if(opt.push!==false){
    var url='#/'+name;
    try{
      if(opt.replace) history.replaceState({r:name},'',url);
      else history.pushState({r:name},'',url);
    }catch(e){ location.hash=url; }
  }
}
function goBack(){
  /* 有历史记录就后退，没有（直接打开深链接）就回首页 */
  if(history.length>1){ history.back(); return; }
  go('home',{replace:true});
}
function enter(name){
  if(name==='home')        renderHome();
  else if(name==='points') renderPoints();
  else if(name==='schools')renderSchools();
  else if(name==='cities') renderCities();
  else if(name==='handbook')renderHandbook();
  else if(name==='search') { var si=$('searchInput'); if(si) setTimeout(function(){ si.focus(); },80); if(window._lastKw) doSearch(window._lastKw); }
  else if(name==='marks')  withData(renderMarks);
  else if(name==='quiz')   enterQuiz();
  else if(name==='result') renderResult();
}
function openSearch(){ go('search'); }

/* ===================== 4 首页 ===================== */
function renderHome(){
  var g=MG;
  var yrs=(META.years||[]).filter(Boolean);

  if($('heroSub')) $('heroSub').innerHTML =
    '以 <b>深圳各区统考与名校校卷</b> 为主（'+g.local+' 组），共覆盖 <b>'+
    (yrs[0]||'2021')+'—'+(yrs[yrs.length-1]||'2027')+'</b> 学年的<b>全部非选择题</b>：'+
    '材料题、辨析题按单元、课时、考点逐题练习，材料、配图、表格完整呈现，参考答案与逐问解析一问不漏；'+
    '覆盖统编版 4 单元中真题实际出现的 <b>'+g.lessons+' 课 '+g.points+' 考点</b>。';

  if($('heroStats')) $('heroStats').innerHTML =
    '<div class="st"><div class="n">'+g.groups+'<small>组</small></div><div class="l">材料题</div></div>'+
    '<div class="st"><div class="n">'+g.subs+'<small>问</small></div><div class="l">非选择题设问</div></div>'+
    '<div class="st"><div class="n">'+g.papers+'<small>套</small></div><div class="l">独立试卷</div></div>'+
    '<div class="st"><div class="n">'+g.lessons+'<small>课</small></div><div class="l">真题覆盖</div></div>';

  var mark=loadStore().marks||{};
  function set(id,v){ var e=$(id); if(e) e.textContent=v; }
  set('m1l', g.lessons+' 课');
  set('m1p', g.points+' 考点');
  set('m2n', g.groups+' 组');
  set('m3q', g.hotGroups+' 组');
  set('m4n', ((g.stage&&g.stage['期末'])||0)+' 组');
  set('m5n', (g.schoolAll||[]).length+' 所');
  set('m6n', g.groups+' 组');
  set('m7n', Object.keys(mark).length+' 组');
  set('m8n', (g.cities||[]).length+' 市');
  set('m8q', g.extGroups+' 组');

  renderSchoolGrid();
  renderUnitList();
  renderRanks();
  renderHbPreview();
}

function renderSchoolGrid(){
  var box=$('schoolGrid'); if(!box) return;
  var arr=(MG.schools||[]).length?(MG.schools):((MG.schoolAll||[]).map(function(x){return {n:x.name,c:x.count};}));
  if(!arr.length){ box.innerHTML='<div class="noimg">暂无学校信息。</div>'; return; }
  box.innerHTML=arr.map(function(x){
    return '<button class="tile" onclick="startSchool(\''+esc(x.n).replace(/'/g,"\\'")+'\')">'+
      '<b>'+esc(x.n)+'</b><span>'+x.c+' 组</span></button>';
  }).join('');
}

function renderUnitList(){
  var box=$('unitList'); if(!box) return;
  var units=MG.units||[];
  if(!units.length){ box.innerHTML='<div class="noimg">暂无数据。</div>'; return; }
  box.innerHTML=units.map(function(u,idx){
    var h='<div class="ub'+(idx===0?' open':'')+'"><button class="uh" onclick="this.parentElement.classList.toggle(\'open\')">'+
      '<span class="ui"><b>第'+u.u+'单元</b><span>'+esc(u.name)+'</span></span>'+
      '<span class="uc"><b>'+u.n+'</b>组'+(u.sub?' · '+u.sub+'问':'')+'</span>'+
      '<span class="expbtn"><span class="etxt">展开课时</span><span class="car">▾</span></span></button><div class="ls">';
    (u.lessons||[]).forEach(function(x){
      h+='<button class="lr" onclick="startLesson('+x.l+')"><span class="ln">第 '+x.l+' 课</span>'+
        '<span class="lt">'+esc(x.name)+'</span>'+
        '<span class="lc">'+x.c+' 组</span></button>';
    });
    h+='</div></div>';
    return h;
  }).join('');
}

function renderRanks(){
  var box=$('rankList'); if(!box) return;
  var arr=MG.ranks||[];
  if(!arr.length){ box.innerHTML='<div class="noimg">暂无数据。</div>'; return; }
  var mx=arr[0].count||1;
  box.innerHTML=arr.map(function(x,i){
    return '<button class="rk" onclick="startPoint(\''+esc(x.name).replace(/'/g,"\\'")+'\')">'+
      '<span class="r">'+String(i+1).padStart(2,'0')+'</span>'+
      '<span class="t">'+esc(x.name)+'</span>'+
      '<span class="bar"><i style="width:'+Math.round(x.count/mx*100)+'%"></i></span>'+
      '<span class="c">'+x.count+' 组</span></button>';
  }).join('');
}

function renderHbPreview(){
  var box=$('hbPreview'); if(!box) return;
  var arr=MG.hb||[];
  if(!arr.length){ box.innerHTML='<div class="noimg">手册未载入。</div>'; return; }
  box.innerHTML=arr.map(function(c){
    return '<button class="mode" style="min-height:0" onclick="hbFromHome(\''+c.no+'\')">'+
      '<span class="idx">第'+c.no+'章</span>'+
      '<h3 style="font-size:16px">'+esc(c.title)+'</h3>'+
      '<p>'+esc(c.lead)+'…</p>'+
      '<span class="go">去看这一章 →</span></button>';
  }).join('');
}
function hbFromHome(no){
  go('handbook');
  setTimeout(function(){ hbJump(no); },280);
}

/* ===================== 5 题目卡片 ===================== */
function cardHTML(q, opt){
  opt=opt||{};
  var h='<div class="mcard" id="card-'+q.id+'">';

  h+='<div class="mhead">';
  if(q.lesson) h+='<span class="chip u'+q.unit+'">第'+q.lesson+'课 '+esc(q.lessonName||'')+'</span>';
  if(q.point)  h+='<span class="chip">'+esc(q.point)+'</span>';
  if(q.level)  h+='<span class="chip'+(q.level==='提高'?' hard':'')+'">'+q.level+'</span>';
  if(q.stage)  h+='<span class="chip mock">'+esc(q.year)+' · '+esc(q.stage)+'</span>';
  h+='<span class="qid" onclick="copyQid(\''+esc(q.qid)+'\',this)" title="点击复制 QID">'+esc(q.qid)+'</span>';
  h+='</div>';

  /* 答题导语（如「阅读材料，回答问题」）在原卷里是整题的统一要求，
     不该占「材料一」。这里识别后并入题干显示：文字完整保留、材料段不删除，
     只是不贴材料标签；材料序号按真实内容重新计。 */
  var LEAD_IN_RE=/^\s*(?:[（(]\s*\d+\s*分\s*[）)]\s*)?(?:阅读(?:下列|以下)?材料[，,、]?\s*(?:结合所学知识[，,]\s*)?(?:简要)?(?:回答(?:下列)?问题|回答以下问题|回答问题|完成(?:下列)?问题|完成任务)|情境分析[，,]\s*回答(?:下列)?问题|回答(?:下列)?问题)[。．.：:]?\s*/;
  var leadParts=[];
  var viewMats=(q.mats||[]).map(function(m){
    var text=String(m.text||'');
    var mm=LEAD_IN_RE.exec(text);
    if(!mm) return m;
    var lead=text.slice(0,mm[0].length).trim();
    var rest=text.slice(mm[0].length).trim().replace(/^[（(]?共?\d+\s*分[）)]?[。．.]?\s*/,'').trim();
    if(lead && leadParts.indexOf(lead)<0) leadParts.push(lead);
    var o={text:rest}; o.imgs=m.imgs||[]; o.tables=m.tables||[]; return o;
  });
  var stemText=String(q.stem||'').trim();
  if(leadParts.length) stemText=stemText?stemText+'\n'+leadParts.join('\n'):leadParts.join('\n');
  if(stemText) h+='<div class="mstem">'+paragraphs(stemText)+'</div>';

  var srcLabel=esc((q.paper||'本题')+' 第'+(q.num||'')+'题');
  /* 表格单元格里，原卷的多段文字常被压成一行：题号1．2．3．、
     「甲方（…）：乙方（…）：」、记录一/二/三、①②③ 列项等。
     这里按明确标记补 <br> 分段；只对纯文字单元格、且含标记时处理，避免破坏内嵌 <img>/<table>。 */
  function wrapCellText(html){
    return html.replace(/(<t[dh][^>]*>)([\s\S]*?)(<\/t[dh]>)/gi,function(all,open,inner,close){
      if(/<[^>]+>/.test(inner)) return all;             // 单元格内含标签，跳过
      var s=inner.trim();
      if(s.length<40) return all;
      var out=s;
      // 问卷/多小题：若单元格内有 2 个以上「数字．」题号，则每个题号、
      // 以及其 A．B．C．选项前都换行（年份用「年/月」不带全角点，不会误伤）
      var qmarks=s.match(/[1-9][．、]/g)||[];
      if(qmarks.length>=2){
        out=out.replace(/(?=[1-9][．、]\s*\S)/g,'<br>')
               .replace(/(?=[A-Z][．、]\s*\S)/g,'<br>');
        return open+out.replace(/^<br>/,'').trim()+close;
      }
      // 题号：在「1．」「2．」前换行（前面是句号/选项/结尾等非数字）
      out=out.replace(/(?<=[。；;)）])\s*(?=[1-9][．．、]\s*\S)/g,'<br>');
      // 角色对话：「小敏：」「甲方（孩子）：」等，前面是句末时换行
      out=out.replace(/(?<=[。！？；;])\s*(?=[\u4e00-\u9fa5]{1,6}[（(][^）)]{1,8}[）)]?[：:]|[\u4e00-\u9fa5]{1,4}[：:])/g,'<br>');
      // 记录一、记录二、记录三
      out=out.replace(/(?<=[。！？])\s*(?=记录[一二三四五六九十])/g,'<br>');
      // 《标题》后紧跟正文（标题后直接是叙述文字）
      out=out.replace(/(?<=》)(?=[\u4e00-\u9fa5]{4,})/g,'<br>');
      // ①②③④ 列项前换行（前面是分号或文字）
      out=out.replace(/(?<=[；;])\s*(?=[①②③④⑤⑥])/g,'<br>');
      return out===s?all:open+out+close;
    });
  }
  function tblHTML(t){
    var s=String(t||'').replace(/<img(?![^>]*\balt\s*=)/gi,'<img alt="表格配图 · '+srcLabel+'"');
    if(window.imgUrl) s=s.replace(/(\bsrc=")(images\/[^"]+)(")/g,function(m,x,u,y){return x+window.imgUrl(u)+y;});
    return wrapCellText(s);
  }

  var renderedTbl={}, renderedTblKeys=[], matVis=0;
  viewMats.forEach(function(m,i){
    var hasText=!!(m.text||'').trim();
    var hasImg=m.imgs&&m.imgs.length;
    var hasTbl=m.tables&&m.tables.length;
    if(!hasText && !hasImg && !hasTbl) return;
    var vis=matVis++;
    h+='<div class="mat"><span class="mtag">材料'+matsNum(vis)+'</span>';
    if(hasText) h+='<div class="mtext">'+splitSrc(m.text)+'</div>';
    if(hasImg){
      h+='<div class="mimgs">'+m.imgs.map(function(u){
        return '<img src="'+(window.imgUrl?window.imgUrl(u):u)+'" alt="材料'+(vis+1)+'配图 · '+srcLabel+'" loading="lazy" data-zoom="1">';
      }).join('')+'</div>';
    }
    if(hasTbl){
      (m.tables||[]).forEach(function(ti){
        var t=(q.tables||[])[ti];
        if(t){ h+='<div class="tblwrap">'+tblHTML(t)+'</div>'; renderedTbl[ti]=1; renderedTblKeys.push(ti); }
      });
    }
    h+='</div>';
  });

  (q.tables||[]).forEach(function(t,i){
    if(renderedTbl[i]) return;
    h+='<div class="tblwrap">'+tblHTML(t)+'</div>';
    renderedTblKeys.push(i);
  });

  /* 去重：材料内图片、表格内嵌 <img>、顶层 imgs 三者可能指向同一文件，
     只允许第一次出现。表格里的图必须算作"已用"，否则会再渲染一遍。 */
  var used={};
  (q.mats||[]).forEach(function(m){ (m.imgs||[]).forEach(function(u){ used[u]=1; }); });
  renderedTblKeys.forEach(function(ti){
    var html=(q.tables||[])[ti]||'';
    var re=/<img[^>]*src="([^"]+)"/g, mm;
    while((mm=re.exec(html))){ used[mm[1]]=1; used[mm[1].replace(/^images\//,'')]=1; }
  });
  var rest=(q.imgs||[]).filter(function(u){ return !used[u] && !used[u.replace(/^images\//,'')]; });
  if(rest.length){
    h+='<div class="qimgs">'+rest.map(function(u){
      return '<img src="'+(window.imgUrl?window.imgUrl(u):u)+'" alt="题目配图 · '+srcLabel+'" loading="lazy" data-zoom="1">';
    }).join('')+'</div>';
  }

  if(q.noimg) h+='<div class="noimg">'+esc(q.noimg)+'</div>';

  if(q.subs&&q.subs.length){
    h+='<div class="subs">';
    q.subs.forEach(function(s){
      h+='<div class="sub"><span class="sno">'+s.no+'</span><span class="stx">'+esc(s.text)+'</span></div>';
    });
    h+='</div>';
  }

  if(!opt.preview){
    h+='<div class="ansarea">'+
       '<div class="ahd2"><span class="ttl">我的答案</span>'+
       '<span class="ahint">先写自己的，再批改评分或查看答案</span></div>'+
       '<textarea id="ta-'+q.id+'" placeholder="按设问序号分点写，如：(1)……(2)……"></textarea>'+
       '<div class="aacts">'+
       '<button class="btn pri sm" id="btnGrade-'+q.id+'" onclick="runGrade('+q.id+')">✎ 批改得分</button>'+
       '<button class="btn gho sm" id="btnReveal-'+q.id+'" onclick="revealAns('+q.id+')">查看答案</button>'+
       '</div></div>';
  }

  if(!opt.preview){
    var warn=q.ansWarn||q.expNote||q.stemWarn;
    h+=(warn?'<div class="mansw"><div class="noimg" style="margin:0 0 10px">'+esc(warn)+'</div>':'<div class="mansw">')+
      '<div class="ahd"><span class="lb">参考答案与逐问解析</span>'+
      '<span class="rt">'+((q.subs||[]).length)+' 问</span></div>'+
      '<div id="ansBox-'+q.id+'" class="masked">'+ansHTML(q)+'</div>'+
      '<div id="gradeBox-'+q.id+'" class="gradebox"></div></div>';
  }else{
    h+='<div class="mansw"><div class="ahd"><span class="lb">参考答案与逐问解析</span>'+
      '<span class="rt">点「开始练习」可完整作答</span></div>'+
      '<div id="ansBox-'+q.id+'">'+ansHTML(q)+'</div></div>';
  }

  if(q.srcLine) h+='<div class="srcfoot">'+esc(q.srcLine)+'</div>';
  h+=similarHTML(q);

  h+='</div>';
  return h;
}

/* 相似题标注：显眼位置 + 可跳转 */
function similarHTML(q){
  var dup=q.dupOf;
  /* dupOf 已经在醒目的“本题与…”行展示过，相似列表不再重复同一题；也不展示自己 */
  var list=(q.similar||[]).filter(function(s){
    return String(s.qid)!==String(q.qid) && !(dup && String(s.qid)===String(dup.qid));
  });
  if(!list.length && !dup) return '';
  var h='<div class="simbox">';
  h+='<div class="simhd"><span class="simtag">相似题</span>'+
     '<span class="simtip">同一份卷子或被多校选用的题目，可对比设问差异</span>'+
     ((q.similarTotal&&q.similarTotal>1)
        ? '<span class="simcnt">同组另有 '+(q.similarTotal-1)+' 题</span>' : '')+
     '</div>';
  if(dup && dup.qid){
    h+='<div class="simrow dup">'+
       '<span class="simlb">本题与</span>'+
       '<button class="simgo" onclick="startOneById('+dup.id+','+q.id+')">'+
         esc(shortPaper(dup.paper))+' 第'+dup.num+'题 <span class="simqid">'+esc(dup.qid)+'</span>'+
       '</button>'+
       '<span class="simlb2">内容更全，点此对比</span></div>';
  }
  if(list.length){
    h+='<div class="simlist">';
    list.forEach(function(s){
      var pct=Math.round((s.score||0)*100);
      h+='<button class="simitem" onclick="startOneById('+s.id+','+q.id+')">'+
         '<span class="simpp">'+esc(shortPaper(s.paper))+'</span>'+
         '<span class="simnn">第'+s.num+'题</span>'+
         '<span class="simqid">'+esc(s.qid)+'</span>'+
         (pct>=80?'<span class="simpct">高度相似</span>':
           pct>=60?'<span class="simpct mid">较相似</span>':'<span class="simpct low">部分相似</span>')+
       '</button>';
    });
    h+='</div>';
  }
  h+='</div>';
  return h;
}
function shortPaper(p){
  p=String(p||'');
  return p.replace(/^广东省?/,'')
          .replace(/(\d{4})[-\u2014]{1,2}(\d{4})学年/,'$1-$2 ')
          .replace(/(部编版|统编版)/g,'')
          .replace(/(七年级|初中)/g,'')
          .replace(/(上学期|第一学期|上学期)/g,'')
          .replace(/(历史试题|历史试卷|历史学科试题|历史期末|历史期中)/g,'')
          .replace(/\s{2,}/g,' ')
          .trim();
}
/* 相似题对比：记录来源，支持逐级返回原题 */
var SIMSTACK=[];
function startOneById(id,fromId){
  withData(function(){
    var q=(INDEX.length?INDEX:ALL).filter(function(r){ return String(r.id)===String(id); })[0];
    if(!q){ toast('没找到这道题'); return; }
    if(fromId!=null){
      var from=ALL.filter(function(r){ return String(r.id)===String(fromId); })[0]
        || (INDEX.length?INDEX:ALL).filter(function(r){ return String(r.id)===String(fromId); })[0];
      if(from && (!SIMSTACK.length || String(SIMSTACK[SIMSTACK.length-1].id)!==String(from.id))){
        SIMSTACK.push({id:from.id,qid:from.qid,paper:from.paper,num:from.num,
          answers:Object.assign({},QZ.answers), revealed:Object.keys(QZ.revealed||{}),
          list:(QZ.list||[]).slice(), i:QZ.i, mode:QZ.mode, kind:QZ.kind});
      }
    }else if(!QZ.origin){ SIMSTACK=[]; }
    var org=SIMSTACK[SIMSTACK.length-1]||null;
    startQuiz([q],'相似题对比',null,{defer:true,origin:org});
  });
}
function backToOrigin(){
  var o=QZ.origin;
  if(!o){ toast('没有可返回的原题'); return; }
  withData(function(){
    var q=(INDEX.length?INDEX:ALL).filter(function(r){ return String(r.id)===String(o.id); })[0];
    var st=SIMSTACK.pop();
    var prev=SIMSTACK[SIMSTACK.length-1]||null;
    if(!q){ toast('原题已不在题库'); QZ.origin=prev; renderQ(); return; }
    if(st && st.list && st.list.length){
      /* 恢复进入相似题之前的完整练习列表与位置，保证「下一题」可继续 */
      QZ.list=st.list;
      QZ.i=Math.min(Math.max(0,st.i||0),QZ.list.length-1);
      QZ.mode=st.mode||'练习'; QZ.kind=st.kind||'';
      QZ.answers=st.answers||{}; QZ.revealed={};
      (st.revealed||[]).forEach(function(id){ QZ.revealed[id]=1; });
      QZ.marks=loadStore().marks||{};
      QZ.origin=prev;
      ensureIds([QZ.list[QZ.i] && QZ.list[QZ.i].id]).then(function(){
        var full=ALL.filter(function(r){ return r.id===(QZ.list[QZ.i]||{}).id; })[0];
        if(full) QZ.list[QZ.i]=full;
        persistSess(); renderQ();
      }).catch(function(){ persistSess(); renderQ(); });
      return;
    }else{
      /* 旧会话兼容：没有保存原列表，只能回到单题 */
      startQuiz([q],(st&&st.mode)||'相似题对比',st&&st.kind);
      if(st){
        QZ.answers=st.answers||{}; QZ.revealed={};
        (st.revealed||[]).forEach(function(id){ QZ.revealed[id]=1; });
      }
      QZ.origin=prev;
    }
    persistSess(); renderQ();
  });
}

function copyQid(t,node){
  try{
    navigator.clipboard.writeText(t);
    var old=node.textContent; node.textContent='已复制';
    setTimeout(function(){ node.textContent=old; },900);
  }catch(e){}
}
function matsNum(i){
  var cn=['一','二','三','四','五','六','七','八','九','十','十一','十二'];
  return cn[i]||(i+1);
}
function paragraphs(t){
  return String(t||'').split(/\n+/).filter(Boolean)
    .map(function(x){ return '<p>'+esc(x)+'</p>'; }).join('');
}
function splitSrc(t){
  return String(t||'').split(/\n/).map(function(x){
    x=x.trim(); if(!x) return '';
    if(/^[—–\-]{1,2}\s*(摘编自|据|引自|摘自|整理自|选自)/.test(x)||/^——/.test(x))
      return '<span class="msrc">'+esc(x)+'</span>';
    /* 任务/探究/环节标题：单独成行并高亮 */
    if(/^【[^】]{2,26}】/.test(x))
      return '<p class="tagline">'+esc(x)+'</p>';
    return '<p>'+esc(x)+'</p>';
  }).join('');
}

function ansHTML(q){
  var ans=String(q.ans||'').trim(), exp=String(q.exp||'').trim();
  var aParts=splitBySub(ans), eParts=splitBySub(exp), subs=q.subs||[], h='';

  if(aParts.length>1 && subs.length && subs.some(function(s){ return (s.exp||'').trim(); })){
    aParts.forEach(function(p){
      h+='<div class="qblock">'+
         '<div class="qans"><div class="qn">第 '+p.no+' 问 答案</div><div class="qt">'+esc(p.text)+'</div></div>';
      var sp=subs.filter(function(x){ return x.no===p.no; })[0];
      var e=sp&&(sp.exp||'').trim();
      if(e) h+='<div class="mexp"><span class="eh">第 '+p.no+' 问 解析</span><div class="eb">'+esc(e)+'</div></div>';
      h+='</div>';
    });
    return h;
  }

  if(aParts.length>1){
    var eMap={};
    eParts.forEach(function(p){ eMap[p.no]=p.text; });
    aParts.forEach(function(p){
      h+='<div class="qblock">'+
         '<div class="qans"><div class="qn">第 '+p.no+' 问 答案</div><div class="qt">'+esc(p.text)+'</div></div>';
      var e=eMap[p.no];
      if(e) h+='<div class="mexp"><span class="eh">第 '+p.no+' 问 解析</span><div class="eb">'+esc(e)+'</div></div>';
      h+='</div>';
    });
    var extra=eParts.filter(function(p){ return !aParts.some(function(x){ return x.no===p.no; }); });
    if(extra.length){
      h+='<div class="mexp"><span class="eh">补充解析</span><div class="eb">'+
        extra.map(function(p){ return '('+p.no+')'+esc(p.text); }).join('\n')+'</div></div>';
    }
    return h;
  }

  if(ans){
    h+='<div class="qans"><div class="qn">参考答案</div><div class="qt">'+esc(ans)+'</div></div>';
  }else{
    h+='<div class="noimg">本题原卷未提供参考答案。</div>';
  }
  if(exp){
    if(eParts.length>1){
      eParts.forEach(function(p){
        h+='<div class="mexp"><span class="eh">第 '+p.no+' 问 解析</span><div class="eb">'+esc(p.text)+'</div></div>';
      });
    }else{
      h+='<div class="mexp"><span class="eh">逐问解析</span><div class="eb">'+esc(exp)+'</div></div>';
    }
  }
  return h;
}

function splitBySub(text){
  var re=/[（(]\s*(\d{1,2})\s*[）)]/g,m,pos=[],out=[];
  while((m=re.exec(text))) pos.push({s:m.index,no:+m[1],e:m.index+m[0].length});
  if(!pos.length) return [];
  for(var i=0;i<pos.length;i++){
    var end=(i+1<pos.length)?pos[i+1].s:text.length;
    var seg=text.slice(pos[i].e,end).trim();
    if(seg) out.push({no:pos[i].no,text:seg});
  }
  return out;
}

/* ===================== 6 练习与结算 ===================== */
var QZ={list:[],i:0,mode:'',answers:{},revealed:{},marks:{},kind:''};

function persistSess(){
  if(!QZ.list.length){ return; }
  var s={mode:QZ.mode, kind:QZ.kind, ids:QZ.list.map(function(r){ return r.id; }), i:QZ.i,
         answers:QZ.answers, revealed:Object.keys(QZ.revealed), origin:QZ.origin||null,
         simstack:(SIMSTACK||[]).map(function(x){
           return {id:x.id,qid:x.qid,paper:x.paper,num:x.num,answers:x.answers||{},
                   revealed:x.revealed||[],i:x.i||0,mode:x.mode||'',kind:x.kind||'',
                   ids:(x.list||[]).map(function(r){ return r.id; })};
         }), at:Date.now()};
  try{ localStorage.setItem(LSS,JSON.stringify(s)); }catch(e){}
}
var _pT=null;
function persistSessSoon(){
  clearTimeout(_pT);
  _pT=setTimeout(persistSess,700);
}
function readSess(){
  try{ return JSON.parse(localStorage.getItem(LSS)||'null'); }catch(e){ return null; }
}
function clearSess(){ try{ localStorage.removeItem(LSS); }catch(e){} }

function startQuiz(list,mode,kind,opt){
  if(!list||!list.length){ toast('该范围暂时没有题目'); return; }
  QZ.list=list; QZ.i=0; QZ.mode=mode||''; QZ.kind=kind||'';
  QZ.answers={}; QZ.revealed={};
  /* origin 用于「返回原题」按钮：startQuiz 默认清空，由调用方通过 opt 指定 */
  QZ.origin=(opt&&opt.origin!==undefined)?opt.origin:null;
  QZ.marks=loadStore().marks||{};
  persistSess();
  go('quiz');
  if(opt&&opt.defer){
    /* 只等当前这道题所在分片，其余后台续载 */
    var firstCi=Math.floor((Number(list[0].id)-1)/(META.chunkSize||12));
    if(!opt.preloading) loading(true,'正在载入题目…');
    Promise.all([loadChunk(firstCi).catch(function(){}),loadChunk(0).catch(function(){})])
      .then(function(){ return ensureIds([list[0].id]); }).then(function(){
      loading(false);
      renderQ();
      prefetchIds(list.map(function(r){ return r.id; }));
    }).catch(function(){ loading(false); renderQ(); });
  }else{
    renderQ();
  }
}

/* 从一个题库入口进入练习：
   1) 先用索引筛选出题目清单（21KB，秒出）
   2) 只拉这批题所在的详情分片（首批 5 题先可做）
   3) 剩余分片后台静默续载 */
/* 有些入口（考点全集/高频）需要完整 points，索引不够时退回全量 */
function startQuizFull(fn,mode,kind){
  loading(true,'正在载入题目…');
  Promise.all([ensureIndex(),ensureData({silent:true})]).then(function(){
    loading(false);
    var d=fn(ALL);
    if(!d||!d.length){ toast('该范围暂时没有题目'); return; }
    startQuiz(d,mode,kind,{defer:true,preloading:true});
  }).catch(function(){ loading(false); toast('题库载入失败，请刷新'); });
}
function startQuizWith(fn,mode,kind){
  /* 索引与首片并行下载：两个请求同时在途，只等最慢那个 */
  var warm=(!INDEX_READY && !LOADED[0]) ? loadChunk(0).catch(function(){}) : Promise.resolve();
  loading(true,'正在载入题目…');
  Promise.all([ensureIndex(),warm]).then(function(res){
    var d=fn(res[0]||INDEX);
    if(!d||!d.length){ loading(false); toast('该范围暂时没有题目'); return; }
    startQuiz(d,mode,kind,{defer:true,preloading:true});
  }).catch(function(){ loading(false); toast('题库索引载入失败，请刷新'); });
}
function startSeq(){
  startQuizWith(function(d){
    return d.slice().sort(function(a,b){
      var la=a.lesson||99, lb=b.lesson||99;
      return la!==lb?la-lb:a.id-b.id;
    });
  },'全库顺序');
}
function startRandom(){
  /* 随机练习：只等第 0 片（约 12 题），先用这批开局，剩余边走边载 */
  if(!LOADED[0]) loadChunk(0).catch(function(){});
  startQuizWith(function(d){
    var ready=readyPool(d);
    var list=pickRandom(ready,30);
    if(list.length<30){
      var have={}; list.forEach(function(r){ have[r.id]=1; });
      var rest=pickRandom(d.filter(function(r){ return !have[r.id]; }),30-list.length);
      list=list.concat(rest);
    }
    /* 已加载分片（含第 0 片）里的题排在前面：首题必定秒开，后面的边走边载 */
    var cs=META.chunkSize||12;
    var loaded={}; ALL.forEach(function(r){ loaded[r.id]=1; });
    list.sort(function(a,b){
      var la=(loaded[a.id]||Math.floor((a.id-1)/cs)===0)?0:1;
      var lb=(loaded[b.id]||Math.floor((b.id-1)/cs)===0)?0:1;
      return la-lb;
    });
    return list;
  },'随机练习','random');
}
/* 从全库随机抽 n 组（排除 exclude 里的 id） */
/* 优先从已加载分片抽题：首屏只需等一片就能开局，剩余后台补 */
function readyPool(d){
  if(!ALL_READY && ALL.length){
    var m={}; ALL.forEach(function(r){ m[r.id]=1; });
    return (d||INDEX).filter(function(r){ return m[r.id]; });
  }
  return d||INDEX;
}
function pickRandom(d,n,exclude){
  var pool=(d||ALL).filter(function(r){ return !exclude||!exclude[r.id]; });
  if(pool.length<=n) return pool.slice();
  for(var i=pool.length-1;i>0;i--){ var j=Math.floor(Math.random()*(i+1)),t=pool[i];pool[i]=pool[j];pool[j]=t; }
  return pool.slice(0,n);
}
/* 随机练习：再来一组 30 题（尽量避开刚做过的） */
function randomNext(){
  var done={};
  (QZ.list||[]).forEach(function(r){ done[r.id]=1; });
  var res=readResult();
  if(res&&res.items) res.items.forEach(function(x){ done[x.id]=1; });
  ensureIndex().then(function(){
    var pool=INDEX.length?INDEX:ALL;
    var list=pickRandom(pool,30,done);
    if(list.length<30) list=pickRandom(pool,30,null);   /* 剩余不足就整库重抽 */
    startQuiz(list,'随机练习 · 第'+(readResultCount()+1)+'组','random',{defer:true});
  });
}
function readResultCount(){
  var n=0;
  try{ n=parseInt(localStorage.getItem('sz7h_mat_rc')||'0',10)||0; }catch(e){}
  return n;
}
function startPoint(p){
  startQuizFull(function(d){
    return d.filter(function(r){ return r.point===p||(r.points||[]).indexOf(p)>=0; });
  },'考点：'+p);
}
function startLesson(k){
  startQuizWith(function(d){
    return d.filter(function(r){ return (r.lessons||[]).indexOf(k)>=0||r.lesson===k; });
  },'第 '+k+' 课');
}
function startStage(s){
  startQuizWith(function(d){
    return d.filter(function(r){ return r.stage===s; });
  },s+'卷专场');
}
function startSchool(s){
  startQuizWith(function(d){
    return d.filter(function(r){ return r.school===s; });
  },s);
}
function startCity(c){
  startQuizWith(function(d){
    return d.filter(function(r){ return (r.city||'外地')===c; });
  },c+'卷');
}
function startHot(){
  var hot=(MG.ranks||[]).map(function(x){ return x.name; });
  startQuizFull(function(d){
    return d.filter(function(r){
      return hot.indexOf(r.point)>=0 || (r.points||[]).some(function(p){ return hot.indexOf(p)>=0; });
    }).sort(function(a,b){ return (a.lesson||99)-(b.lesson||99); });
  },'高频冲刺 TOP10');
}
function startOne(id){
  ensureIndex().then(function(){
    var q=(INDEX.length?INDEX:ALL).filter(function(r){ return String(r.id)===String(id); })[0];
    if(!q){ toast('没找到这道题'); return; }
    startQuiz([q],'单题练习',null,{defer:true});
  }).catch(function(){ toast('题库索引载入失败，请刷新'); });
}

function enterQuiz(){
  if(QZ.list.length){ renderQ(); return; }
  var s=readSess();
  if(!s||!s.ids||!s.ids.length){ go('home',{replace:true}); return; }
  loading(true,'正在恢复上次的练习…');
  ensureIds(s.ids).then(function(){
    loading(false);
    var map={};
    ALL.forEach(function(r){ map[r.id]=r; });
    var list=s.ids.map(function(id){ return map[id]; }).filter(Boolean);
    if(!list.length){ clearSess(); go('home',{replace:true}); toast('上次的练习已失效'); return; }
    QZ.list=list;
    QZ.i=Math.min(Math.max(0,s.i||0),list.length-1);
    QZ.mode=s.mode||'练习';
    QZ.answers=s.answers||{};
    QZ.revealed={};
    (s.revealed||[]).forEach(function(id){ QZ.revealed[id]=1; });
    QZ.origin=s.origin||null;
    SIMSTACK=(s.simstack||[]).map(function(x){
      return {id:x.id,qid:x.qid,paper:x.paper,num:x.num,answers:x.answers||{},
              revealed:x.revealed||[],i:x.i||0,mode:x.mode||'',kind:x.kind||'',
              list:(x.ids||[]).map(function(id){ return map[id]; }).filter(Boolean)};
    });
    if(QZ.origin && !SIMSTACK.length){
      SIMSTACK=[{id:QZ.origin.id,qid:QZ.origin.qid,paper:QZ.origin.paper,num:QZ.origin.num,
                 list:list.slice(),i:0,mode:QZ.mode,kind:QZ.kind}];
    }
    QZ.marks=loadStore().marks||{};
    renderQ();
    toast('已恢复上次进度：第 '+(QZ.i+1)+' 题');
  }).catch(function(){ loading(false); });
}

function renderQ(){
  var q=QZ.list[QZ.i];
  if(!q){ go('home',{replace:true}); return; }
  /* 精简索引里的条目没有材料/答案，需要先把详情分片拉到内存 */
  if(q.__slim || (!q.mats && !q.subs && !q.ans)){
    var curId=q.id;
    var withDetail=ALL.filter(function(r){ return r.id===curId; })[0];
    if(withDetail && withDetail.mats!==undefined){ QZ.list[QZ.i]=withDetail; q=withDetail; }
    else{
      loading(true,'正在载入题目…');
      ensureIds([curId]).then(function(){
        loading(false);
        var full=ALL.filter(function(r){ return r.id===curId; })[0];
        if(full){ QZ.list[QZ.i]=full; renderQ(); prefetchIds(QZ.list.map(function(r){ return r.id; })); }
        else{ toast('题目载入失败，请重试'); }
      }).catch(function(){ loading(false); toast('题目载入失败，请重试'); });
      return;
    }
  }
  if($('qzProg')) $('qzProg').textContent=(QZ.i+1)+' / '+QZ.list.length;
  if($('qzBar'))  $('qzBar').style.width=((QZ.i)/QZ.list.length*100)+'%';
  if($('qzMode')) $('qzMode').textContent=QZ.mode;
  if($('btnPrev'))$('btnPrev').disabled=QZ.i<=0;
  if($('btnNext'))$('btnNext').textContent=(QZ.i>=QZ.list.length-1)?'完成并看结果':'下一题 →';
  var sb=$('btnSimBack');
  if(sb){
    sb.style.display=QZ.origin?'inline-flex':'none';
    if(QZ.origin) sb.textContent='返回原题 '+(QZ.origin.qid||'');
  }
  syncMarkBtn();

  $('qzContent').innerHTML=cardHTML(q,{});

  var ta=$('ta-'+q.id);
  if(ta){
    if(QZ.answers[q.id]!=null && QZ.answers[q.id]!=='') ta.value=QZ.answers[q.id];
    /* 回答框随内容自动长高，不用反复拖动；最小高度由 CSS 控制 */
    var grow=function(){
      ta.style.height='auto';
      var min=parseFloat(getComputedStyle(ta).minHeight)||170;
      ta.style.height=Math.max(ta.scrollHeight,min)+'px';
    };
    grow();
    ta.addEventListener('input',function(){
      QZ.answers[q.id]=ta.value;
      grow();
      persistSessSoon();
    });
  }
  if(QZ.revealed[q.id]) revealAns(q.id,true);

  document.querySelectorAll('#qzContent img').forEach(function(im){
    var fit=function(){
      var nw=im.naturalWidth; if(!nw) return;
      if(nw>=140){ im.style.width=''; im.style.height=''; return; }
      var box=im.parentElement?im.parentElement.getBoundingClientRect().width:0;
      var want=Math.min(150,Math.max(nw,box?box*0.5:120));
      im.style.width=Math.round(want)+'px'; im.style.height='auto';
    };
    if(im.complete&&im.naturalWidth) fit(); else im.addEventListener('load',fit,{once:true});
  });
  window.scrollTo(0,0);
  persistSess();
  warmNextQImgs();
}
/* 预热下一题（及再下一题）的图片：一次只渲染一题，点「下一题」时图已在缓存里 */
function warmNextQImgs(){
  try{
    var nxt=(QZ.list||[]).slice(QZ.i+1,QZ.i+3);
    if(!nxt.length) return;
    var seen={},todo=[];
    function add(u){
      if(!u||seen[u]) return; seen[u]=1;
      var rel=u.replace(/^https?:\/\/[^/]+\/+gh\/[^/]+\/[^/]+\/*/,'');
      if(rel.indexOf('images/')!==0) rel='images/'+rel.split('/').pop();
      var full=(window.imgUrl?window.imgUrl(rel):rel);
      if(todo.length<8 || nxt.length===1) todo.push(full);
    }
    nxt.forEach(function(it){
      var q=it;
      if(q.__slim || (!q.mats && !q.subs && !q.ans)){
        var f=ALL.filter(function(r){return r.id===q.id;})[0];
        if(f && f.mats!==undefined) q=f;
      }
      (q.mats||[]).forEach(function(mt){ (mt.imgs||[]).forEach(add); });
      (q.tables||[]).forEach(function(t){
        var re=/<img[^>]*src="([^"]+)"/g,mm;
        while((mm=re.exec(String(t))) ) add(mm[1]);
      });
      (q.imgs||[]).forEach(add);
    });
    todo.slice(0,8).forEach(function(u){
      var im=new Image(); im.decoding='async'; im.src=u;
    });
  }catch(e){}
}

function revealAns(id,silent){
  var box=$('ansBox-'+id); if(!box) return;
  box.classList.remove('masked');
  var btn=$('btnReveal-'+id);
  if(btn){ btn.textContent='已展开'; btn.disabled=true; }
  QZ.revealed[id]=1;
  persistSess();
  if(silent) return;
  var host=box.parentElement;
  if(host&&!host.querySelector('.selfrate')){
    var st=loadStore(), cur=(st.rate||{})[id];
    var d=document.createElement('div');
    d.className='selfrate';
    d.innerHTML='<span class="rl">自评这道题：</span>'+
      '<button class="rtbtn'+(cur===1?' on':'')+'" onclick="rate('+id+',1,this)">基本全对</button>'+
      '<button class="rtbtn'+(cur===2?' on':'')+'" onclick="rate('+id+',2,this)">部分会</button>'+
      '<button class="rtbtn bad'+(cur===0?' on':'')+'" onclick="rate('+id+',0,this)">还不会</button>';
    host.appendChild(d);
  }
}
function rate(id,v,node){
  node.parentElement.querySelectorAll('.rtbtn').forEach(function(b){ b.classList.remove('on'); });
  node.classList.add('on');
  var st=loadStore(); st.rate=st.rate||{}; st.rate[id]=v;
  st.done=Object.keys(st.rate).length; saveStore(st); hudUpdate();
}
/* ===================== 得分点批改（学生确认制） =====================
   思路：从参考答案按句/分号抽「得分点」→ 用关键词重合度预判学生是否写到
   → 学生逐点勾选确认/修正 → 按命中点数 / 总得分点数算百分制得分率。
   纯前端，不依赖网络，结果存本机。 */
var STOP=/^(人物|时间|史实|推论|理由|原因|意义|影响|特点|表现|内容|作用|认识|启示|主张|措施|原则|依据|结论|态度|说明|反映|体现|对待|做法|做法：)[:：]?/;
function normTxt(s){
  return String(s||'').toLowerCase()
    .replace(/[（(][^）)]{0,8}[）)]/g,'')
    .replace(/[，。；、：:,.!！?？\s"'“”‘’《》<>【】\[\]—\-…·]/g,'');
}
/* 从一个得分点抽出用于匹配的关键词（人名/术语/数字/核心短语） */
function pointKeys(t){
  var s=String(t||'');
  var keys=[];
  /* 引号内、书名号内优先 */
  (s.match(/[“"《]([^”"》]{2,20})[”"》]/g)||[]).forEach(function(x){
    keys.push(x.replace(/[“"《》”]/g,''));
  });
  var body=s.replace(/[“"《][^”"》]*[”"》]/g,'');
  /* 数字年份+单位 */
  (body.match(/\d{1,4}(?:年|万年|世纪|月|日|人|次|个|位|项|条)?/g)||[]).forEach(function(x){
    if(x.length>=2) keys.push(x);
  });
  /* 按顿号/逗号/分号/句号/斜杠切分后的短语（2-16字） */
  body.split(/[、，,；;。\/]+/).forEach(function(x){
    x=x.replace(STOP,'').replace(/^[的了是在有和为与及对把被从]$/,'').trim();
    if(x.length>=2 && x.length<=16) keys.push(x);
    /* 长短语再取 2-6 字的核心片段 */
    if(x.length>6){
      for(var i=0;i+4<=x.length;i+=4) keys.push(x.slice(i,i+4));
    }
  });
  return keys.filter(function(k){ return k && k.length>=2; })
    .filter(function(k,i,a){ return a.indexOf(k)===i; }).slice(0,12);
}
/* 参考答案 → 分问的得分点数组 */
function extractPoints(q){
  var parts=splitBySub(String(q.ans||'').trim());
  if(!parts.length) parts=[{no:1,text:String(q.ans||'').trim()}];
  return parts.filter(function(p){ return p.text; }).map(function(p){
    var okSeg=function(x){ return x && x.length>=2 && !/^(意对也可|言之有理即可|意思对即可|酌情给分|其他合理答案)$/.test(x.replace(/[（()）。，、；]/g,'')); };
    var raw=String(p.text).split(/[\n；;]+/).map(function(x){ return x.trim(); }).filter(okSeg);
    if(raw.length<2){
      raw=String(p.text).split(/[。]+/).map(function(x){ return x.trim(); }).filter(okSeg);
    }
    if(!raw.length) raw=[String(p.text).trim()];
    return {no:p.no, pts:raw.map(function(t){
      var label=t.match(STOP)? t.match(STOP)[0] : '';
      label=String(label).replace(/[:：]$/,'');
      var body=label? t.slice(label.length).replace(/^[:：]\s*/,'') : t;
      return {t:body, label:label, keys:pointKeys(body)};
    })};
  });
}
function guessHit(pt, stu){
  var s=normTxt(stu);
  if(!s) return false;
  var ks=pt.keys.map(normTxt).filter(function(k){ return k.length>=2; });
  if(!ks.length) return false;
  var hit=0;
  ks.forEach(function(k){
    if(s.indexOf(k)>=0) hit++;
    /* 4字关键词允许命中其中连续3字，容忍个别措辞差异 */
    else if(k.length>=4){
      for(var i=0;i+3<=k.length;i++){ if(s.indexOf(k.slice(i,i+3))>=0){ hit+=0.6; break; } }
    }
  });
  return hit>=1;
}
function gradeKey(id){ return 'g_'+id; }
function loadGrade(id){
  var st=loadStore(); return (st.grades||{})[gradeKey(id)]||null;
}
function saveGrade(id,g){
  var st=loadStore(); st.grades=st.grades||{}; st.grades[gradeKey(id)]=g;
  st.done=Object.keys(st.rate||{}).length; saveStore(st); hudUpdate();
}
function pickFull(id){
  /* 优先用当前练习里已加载的完整题，避免为批改去拉整库 */
  var q=(QZ.list||[]).filter(function(r){ return String(r.id)===String(id) && r.mats!==undefined; })[0];
  if(q) return q;
  q=ALL.filter(function(r){ return String(r.id)===String(id); })[0];
  if(q && q.mats!==undefined) return q;
  return null;
}
function runGrade(id){
  var ready=pickFull(id);
  if(ready){ doGrade(id,ready); return; }
  ensureIds([id]).then(function(){
    var q=ALL.filter(function(r){ return String(r.id)===String(id); })[0];
    if(!q){ toast('题目未载入，请稍后重试'); return; }
    doGrade(id,q);
  }).catch(function(){ toast('题目载入失败，请重试'); });
}
function doGrade(id,q){
  if(!q){ toast('题目未载入，请重试'); return; }
    var ta=$('ta-'+id), stu=ta?ta.value:'';
    if(!stu.trim()){ toast('先写下你的答案，再批改'); if(ta)ta.focus(); return; }
    var groups=extractPoints(q);
    /* 学生答案按问切分，优先用对应问作答匹配 */
    var stuParts=splitBySub(stu), stuMap={};
    stuParts.forEach(function(p){ stuMap[p.no]=p.text; });
    var allStu=stuParts.length? stuParts.map(function(p){ return p.text; }).join(' ') : stu;
    var detail=groups.map(function(gp){
      var mine=stuMap[gp.no]||allStu;
      return {no:gp.no, pts:gp.pts.map(function(pt){
        return {t:pt.t, label:pt.label, on:guessHit(pt,mine)};
      })};
    });
    var g=loadGrade(id);
    /* 如果已有确认记录且答案未变，保留学生勾选 */
    if(g && g.answer===stu && g.detail){
      g.detail.forEach(function(gd,i){
        if(detail[i]) gd.pts.forEach(function(p,j){
          if(detail[i].pts[j]) p.on=!!gd.pts[j].on;
        });
      });
    }
    var total=detail.reduce(function(s,x){ return s+x.pts.length; },0);
    var got=detail.reduce(function(s,x){ return s+x.pts.filter(function(p){ return p.on; }).length; },0);
    var rec={answer:stu, detail:detail, total:total, got:got,
      pct: total?Math.round(got/total*100):0, at:Date.now(), confirmed:false};
    saveGrade(id,rec);
    renderGrade(id,rec);
  toast('已预估命中 '+got+' / '+total+' 个得分点，请逐点确认');
}
function gradePct(detail){
  var t=0,g=0;
  (detail||[]).forEach(function(x){ t+=x.pts.length; g+=x.pts.filter(function(p){ return p.on; }).length; });
  return {t:t,g:g,pct:t?Math.round(g/t*100):0};
}
function renderGrade(id,rec){
  var host=$('gradeBox-'+id); if(!host) return;
  var r=gradePct(rec.detail), col=r.pct>=80?'ok':r.pct>=60?'mid':'bad';
  var h='<div class="ghd"><b>得分点批改</b>'+
    '<span class="gpct '+col+'">'+r.pct+'<small>分</small></span>'+
    '<span class="gsub">命中 '+r.g+' / '+r.t+' 个得分点</span>'+
    '<button class="gclose" onclick="closeGrade('+id+')">收起</button></div>'+
    '<div class="gtip">灰色是预估未命中；点得分点可手动勾选/取消，确认后计入成绩。</div>';
  rec.detail.forEach(function(gd){
    h+='<div class="ggroup"><span class="gno">第 '+gd.no+' 问</span><div class="gpts">';
    gd.pts.forEach(function(p,i){
      h+='<button class="gpt'+(p.on?' on':'')+'" onclick="togglePoint('+id+','+gd.no+','+i+',this)">'+
         '<i>'+(p.on?'✓':'○')+'</i>'+(p.label?'<em>'+esc(p.label)+'：</em>':'')+esc(p.t)+'</button>';
    });
    h+='</div></div>';
  });
  h+='<div class="gfoot"><button class="btn pri sm" onclick="confirmGrade('+id+')">'+
     (rec.confirmed?'已确认 · 点击更新成绩':'确认成绩')+'</button>'+
     '<span class="gnote">得分率 = 命中得分点 ÷ 总得分点 × 100</span></div>';
  host.innerHTML=h; host.classList.add('on');
  setTimeout(function(){ host.scrollIntoView({block:'nearest',behavior:'smooth'}); },80);
}
function togglePoint(id,no,i,node){
  var g=loadGrade(id); if(!g) return;
  var gd=(g.detail||[]).filter(function(x){ return x.no===no; })[0];
  if(!gd||!gd.pts[i]) return;
  gd.pts[i].on=!gd.pts[i].on;
  node.classList.toggle('on',gd.pts[i].on);
  node.querySelector('i').textContent=gd.pts[i].on?'✓':'○';
  var r=gradePct(g.detail);
  g.got=r.g; g.pct=r.pct; g.confirmed=false;
  saveGrade(id,g);
  var el=$('gradeBox-'+id);
  if(el){
    var pc=el.querySelector('.gpct');
    if(pc){ pc.className='gpct '+(r.pct>=80?'ok':r.pct>=60?'mid':'bad'); pc.innerHTML=r.pct+'<small>分</small>'; }
    var sb=el.querySelector('.gsub'); if(sb) sb.textContent='命中 '+r.g+' / '+r.t+' 个得分点';
  }
}
function confirmGrade(id){
  var g=loadGrade(id); if(!g) return;
  g.confirmed=true; g.at=Date.now(); saveGrade(id,g);
  var st=loadStore(); st.graded=st.graded||{}; st.graded[gradeKey(id)]=g.pct; saveStore(st);
  var b=$('gradeBox-'+id); if(b) b.classList.remove('pending');
  toast('成绩已记录：'+g.pct+' 分');
  var btn=b&&b.querySelector('.gfoot .btn'); if(btn) btn.textContent='已确认 · 点击更新成绩';
}
function closeGrade(id){
  var el=$('gradeBox-'+id); if(el){ el.classList.remove('on'); el.innerHTML=''; }
}

function toggleMark(){
  var q=QZ.list[QZ.i]; if(!q) return;
  var on=!QZ.marks[q.id];
  if(on) QZ.marks[q.id]=true; else delete QZ.marks[q.id];
  var st=loadStore(); st.marks=QZ.marks; saveStore(st);
  syncMarkBtn();
  toast(on?'已加入待复习本':'已从待复习本移出');
}
function syncMarkBtn(){
  var q=QZ.list[QZ.i]; if(!q||!$('btnMark')) return;
  var on=!!QZ.marks[q.id];
  $('btnMark').classList.toggle('on',on);
  $('btnMark').textContent=on?'已标记待复习':'标记待复习';
}
function prevQ(){ if(QZ.i>0){ QZ.i--; persistSess(); renderQ(); } }
function nextQ(){
  if(QZ.i>=QZ.list.length-1){ finishQuiz(); return; }
  QZ.i++; persistSess(); renderQ();
}
function quitQuiz(){
  if(QZ.list.length){
    var answered=Object.keys(QZ.answers).filter(function(k){ return (QZ.answers[k]||'').trim(); }).length;
    if(answered && !confirm('还没做完，退出后可以从首页继续上次的进度。\n确定退出？')) return;
  }
  persistSess();
  if(CUR==='quiz'){ SIMSTACK=[]; QZ.origin=null; }
  go('home');
}

/* ---------- 结算 ---------- */
function finishQuiz(){
  var st=loadStore(), rate=st.rate||{}, marks=st.marks||{}, grades=st.grades||{};
  var items=QZ.list.map(function(r){
    var a=QZ.answers[r.id];
    var gr=grades[gradeKey(r.id)];
    return {
      id:r.id, qid:r.qid, point:r.point||'', lesson:r.lesson||0,
      lessonName:r.lessonName||'', stage:r.stage||'', year:r.year||'',
      rate:(rate[r.id]===0?0:(rate[r.id]===1?1:(rate[r.id]===2?2:null))),
      score:(gr&&gr.confirmed)?gr.pct:null,
      wrote:!!(a||'').trim(), revealed:!!QZ.revealed[r.id], mark:!!marks[r.id]
    };
  });
  var res={mode:QZ.mode, items:items, at:Date.now(), kind:QZ.kind||''};
  try{ localStorage.setItem(LSR,JSON.stringify(res)); }catch(e){}
  if(res.kind==='random'){
    try{ localStorage.setItem('sz7h_mat_rc',String(readResultCount()+1)); }catch(e){}
  }
  window._result=res;
  clearSess();
  QZ.list=[]; QZ.i=0; SIMSTACK=[]; QZ.origin=null;
  go('result');
  renderResult();
}
function readResult(){
  if(window._result) return window._result;
  try{ return JSON.parse(localStorage.getItem(LSR)||'null'); }catch(e){ return null; }
}
function renderResult(){
  var res=readResult();
  var box=$('resBody'); if(!box) return;
  if(!res||!res.items||!res.items.length){
    box.innerHTML='<div class="noimg">还没有练习记录。先去练一组材料题吧。</div>';
    if($('resTitle')) $('resTitle').textContent='练习结果';
    return;
  }
  var items=res.items;
  var wrote=items.filter(function(x){ return x.wrote; }).length;
  var rev=items.filter(function(x){ return x.revealed; }).length;
  var good=items.filter(function(x){ return x.rate===1; }).length;
  var half=items.filter(function(x){ return x.rate===2; }).length;
  var bad =items.filter(function(x){ return x.rate===0; }).length;
  var none=items.length-good-half-bad;
  var marked=items.filter(function(x){ return x.mark; }).length;
  var acc=(good+half)?Math.round(good/(good+half)*100):null;
  var scored=items.filter(function(x){ return typeof x.score==='number'; });
  var avgScore=scored.length?Math.round(scored.reduce(function(s,x){ return s+x.score; },0)/scored.length):null;

  if($('resTitle')) $('resTitle').textContent=res.mode||'练习结果';

  var isRandom = res.kind==='random' || /随机/.test(res.mode||'');
  var h='<div class="sec" style="margin-top:4px">'+
    '<div class="sh"><span class="sn">RS</span><h2>'+esc(res.mode||'练习结果')+'</h2>'+
    '<span class="rt">'+(res.at?new Date(res.at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'')+'</span></div>';
  /* 随机练习：结算页最顶部就给"下一组 30 题"，不用往下翻 */
  if(isRandom){
    h+='<div class="resnext">'+
      '<div class="rnbox"><b>做完这一组了</b>'+
        '<span>随机练习每组 30 题，系统会尽量避开刚做过的题</span></div>'+
      '<button class="btn pri rnbtn" onclick="randomNext()">下一组 30 题 →</button>'+
    '</div>';
  }
  h+='<div class="stats" style="grid-template-columns:repeat(4,1fr)">'+
      '<div class="st"><div class="n">'+items.length+'<small>组</small></div><div class="l">本次题量</div></div>'+
      '<div class="st"><div class="n">'+wrote+'<small>组</small></div><div class="l">写了答案</div></div>'+
      '<div class="st"><div class="n">'+rev+'<small>组</small></div><div class="l">展开过答案</div></div>'+
      '<div class="st"><div class="n">'+(acc==null?'–':acc+'<small>%</small>')+'</div><div class="l">自评合格率</div></div>'+
    '</div>';
  if(avgScore!=null){
    h+='<div class="resself scoreline"><span class="rsl">得分点批改</span>'+
       '<span class="rsc ok">平均 '+avgScore+' 分</span>'+
       '<span class="rsc">已批改 '+scored.length+' / '+items.length+' 组</span>'+
       '<span class="rsc non">按命中得分点 ÷ 总得分点计</span></div>';
  }

  h+='<div class="resself">'+
      '<span class="rsl">自评分布</span>'+
      '<span class="rsc ok">基本全对 '+good+'</span>'+
      '<span class="rsc mid">部分会 '+half+'</span>'+
      '<span class="rsc bad">还不会 '+bad+'</span>'+
      (none?'<span class="rsc non">未自评 '+none+'</span>':'')+
      (marked?'<span class="rsc mk">待复习 '+marked+'</span>':'')+
    '</div>';

  var acts=[];
  if(isRandom) acts.push('<button class="btn gho" onclick="randomNext()">再来一组 30 题</button>');
  if(half+bad) acts.push('<button class="btn pri" onclick="retryWeak()">再练「部分会 + 还不会」共 '+(half+bad)+' 组</button>');
  acts.push('<button class="btn gho" onclick="retrySame()">同样范围再来一次</button>');
  acts.push('<button class="btn gho" onclick="go(\'home\')">回首页</button>');
  h+='<div class="resact">'+acts.join('')+'</div>';

  h+='<div class="sh" style="margin:26px 0 10px"><h2 style="font-size:17px">逐题情况</h2>'+
     '<span class="rt">点题可单独重做</span></div><div class="reslist">';
  items.forEach(function(x,i){
    var tag=x.rate===1?'<span class="rsc ok">全对</span>':
            x.rate===2?'<span class="rsc mid">部分会</span>':
            x.rate===0?'<span class="rsc bad">还不会</span>':
                       '<span class="rsc non">未自评</span>';
    h+='<button class="lr resrow" onclick="startOne('+x.id+')">'+
      '<span class="ln">'+String(i+1).padStart(2,'0')+'</span>'+
      '<span class="lt">'+esc(x.point||('第'+x.lesson+'课 '+x.lessonName))+
        (x.mark?' <em class="resmk">待复习</em>':'')+'</span>'+
      '<span class="lc">'+tag+'</span></button>';
  });
  h+='</div></div>';
  box.innerHTML=h;
}
function retrySame(){
  var res=readResult(); if(!res) return;
  withData(function(){
    var map={}; (INDEX.length?INDEX:ALL).forEach(function(r){ map[r.id]=r; });
    var list=res.items.map(function(x){ return map[x.id]; }).filter(Boolean);
    startQuiz(list,res.mode||'重做',res.kind||'',{defer:true});
  });
}
function retryWeak(){
  var res=readResult(); if(!res) return;
  withData(function(){
    var map={}; (INDEX.length?INDEX:ALL).forEach(function(r){ map[r.id]=r; });
    var list=res.items.filter(function(x){ return x.rate===0||x.rate===2; })
      .map(function(x){ return map[x.id]; }).filter(Boolean);
    if(!list.length){ toast('没有需要重练的题'); return; }
    startQuiz(list,'重练薄弱题','weak',{defer:true});
  });
}

/* ===================== 存储 ===================== */
function loadStore(){
  try{ return JSON.parse(localStorage.getItem(LS)||'{}'); }catch(e){ return {}; }
}
function saveStore(o){ try{ localStorage.setItem(LS,JSON.stringify(o)); }catch(e){} }
function hudUpdate(){
  var st=loadStore(), rate=st.rate||{}, good=0,tot=0;
  Object.keys(rate).forEach(function(k){ tot++; if(rate[k]===1) good++; });
  if($('hudDone')) $('hudDone').textContent=st.done||0;
  if($('hudAcc'))  $('hudAcc').textContent=tot?Math.round(good/tot*100)+'%':'–';
  QZ.marks=st.marks||{};
}

/* 聚合数据兼容 name/count 与 n/c 两种写法，避免缓存旧数据时显示 undefined */
function aggName(x){ return typeof x==='string'?x:String((x&&(x.n||x.name))||''); }
function aggCount(x){
  if(typeof x==='number') return x;
  if(!x||typeof x!=='object') return 0;
  return x.c!==undefined?x.c:(x.count!==undefined?x.count:0);
}

/* ===================== 按课时 ===================== */
function renderPoints(){
  var units=MG.units||[];
  if($('ptTotal')) $('ptTotal').textContent=MG.groups+' 组 · '+MG.points+' 考点';
  if($('unitFilter')) $('unitFilter').innerHTML=units.map(function(u,k){
    return '<button class="fb'+(k===0?' on':'')+'" onclick="showUnit('+u.u+',this)">第'+u.u+'单元<em>'+u.n+'</em></button>';
  }).join('');
  if(units.length) showUnit(units[0].u);
  else if($('pointList')) $('pointList').innerHTML='<div class="noimg">暂无数据。</div>';
}
function showUnit(u,node){
  if(node){ node.parentElement.querySelectorAll('.fb').forEach(function(b){ b.classList.remove('on'); }); node.classList.add('on'); }
  var units=MG.units||[], info=null;
  for(var i=0;i<units.length;i++){ if(String(units[i].u)===String(u)) info=units[i]; }
  var host=$('pointList'); if(!host) return;
  if(!info){ host.innerHTML=''; return; }

  var h='<div class="sec" style="margin-top:22px">'+
    '<div class="sh"><span class="sn">'+String(info.u).padStart(2,'0')+'</span><h2>第'+info.u+'单元 '+esc(info.name)+'</h2>'+
    '<span class="rt">'+info.n+' 次（含跨课重复）</span></div>'+
    '<p class="ssub">'+(info.lessons||[]).length+' 课 · '+(info.points||[]).length+' 考点。点课时进入该课全部材料题。</p>';

  h+='<div class="ub open"><button class="uh" onclick="this.parentElement.classList.toggle(\'open\')">'+
    '<span class="ui"><b>第'+info.u+'单元</b><span>'+esc(info.name)+'</span></span>'+
    '<span class="uc"><b>'+info.n+'</b>次</span>'+
    '<span class="expbtn"><span class="etxt">展开课时</span><span class="car">▾</span></span></button><div class="ls">';
  (info.lessons||[]).forEach(function(x){
    h+='<button class="lr" onclick="startLesson('+x.l+')"><span class="ln">第 '+x.l+' 课</span>'+
      '<span class="lt">'+esc(x.name)+'</span>'+
      '<span class="lc">'+x.c+' 组</span></button>';
  });
  h+='</div></div>';

  var pts=(info.points||[]);
  if(pts.length){
    h+='<div class="sec" style="margin-top:24px"><div class="sh"><h2 style="font-size:17px">本单元考点</h2>'+
      '<span class="rt">按考查组数</span></div><div class="g3">';
    pts.forEach(function(p){
      var name=aggName(p);
      var cnt=aggCount(p)||((MG.pointCount||{})[name]||0);
      h+='<button class="mode mini" onclick="startPoint(\''+esc(name).replace(/'/g,"\\'")+'\')">'+
        '<h3>'+esc(name)+'</h3><div class="mt"><i>考查 '+cnt+' 组</i></div></button>';
    });
    h+='</div></div>';
  }
  host.innerHTML=h;
}

/* ===================== 名校 / 外地 ===================== */
function openSchoolList(){ go('schools'); }
function renderSchools(){
  var box=$('schoolAll'); if(!box) return;
  var sch=MG.schoolAll||[], dist=MG.districts||[];
  function mk(arr){
    return arr.map(function(x){
      var name=aggName(x), cnt=aggCount(x);
      return '<button class="mode mini" onclick="startSchool(\''+esc(name).replace(/'/g,"\\'")+'\')">'+
        '<h3>'+esc(name)+'</h3><div class="mt"><i>'+cnt+' 组</i></div></button>';
    }).join('');
  }
  if($('schoolTotal')) $('schoolTotal').textContent=sch.length+' 所 · '+dist.length+' 个区统考 · '+MG.groups+' 组';
  var h='';
  if(sch.length)  h+='<div class="sh" style="margin:6px 0 12px"><h2 style="font-size:16px">学校卷</h2><span class="rt">'+sch.length+' 所</span></div><div class="g3">'+mk(sch)+'</div>';
  if(dist.length) h+='<div class="sh" style="margin:26px 0 12px"><h2 style="font-size:16px">区统考 / 市级模拟卷</h2><span class="rt">'+dist.length+' 个</span></div><div class="g3">'+mk(dist)+'</div>';
  box.innerHTML=h||'<div class="noimg">暂无学校信息。</div>';
}

function openCityList(){ go('cities'); }
function renderCities(){
  var box=$('cityAll'); if(!box) return;
  var arr=MG.cities||[];
  if($('cityTotal')) $('cityTotal').textContent=arr.length+' 市 · '+MG.extGroups+' 组';
  if(!arr.length){ box.innerHTML='<div class="noimg">暂无外地卷。</div>'; return; }
  box.innerHTML='<div class="g3">'+arr.map(function(x){
    var name=aggName(x), cnt=aggCount(x);
    return '<button class="mode mini" onclick="startCity(\''+esc(name).replace(/'/g,"\\'")+'\')">'+
      '<h3>'+esc(name)+'</h3><div class="mt"><i>'+cnt+' 组</i></div></button>';
  }).join('')+'</div>';
}

/* ===================== 待复习本 ===================== */
function openMarkPage(){ go('marks'); }
function renderMarks(){
  var box=$('markList'); if(!box) return;
  var st=loadStore(), marks=st.marks||{};
  var ids=Object.keys(marks).filter(function(k){ return marks[k]; }).map(Number);
  if($('markTotal')) $('markTotal').textContent=ids.length+' 组';
  if(!ids.length){
    box.innerHTML='<div class="noimg">还没有标记的题目。做题时点「标记待复习」，题目就会自动进本子。</div>';
    return;
  }
  var src=INDEX.length?INDEX:ALL;
  var d=src.filter(function(r){ return ids.indexOf(r.id)>=0; });
  if(!d.length){ box.innerHTML='<div class="noimg">标记的题目已不在题库里。</div>'; return; }
  box.innerHTML='<div class="modes">'+d.map(function(r){
    return '<button class="mode" style="min-height:0" onclick="startOne('+r.id+')">'+
      '<span class="idx">'+esc(r.qid)+'</span>'+
      '<h3 style="font-size:15px">'+esc(r.point||'材料题')+'</h3>'+
      '<p>'+esc((r.stem||'').slice(0,60)||'（见材料）')+'…</p>'+
      '<div class="mt"><i>第'+r.num+'题</i><i>'+esc(r.year)+' '+esc(r.stage)+'</i></div>'+
      '<span class="go">重做 →</span></button>';
  }).join('')+'</div>';
}

/* ===================== 7 搜索 ===================== */
function tblText(html){
  return String(html||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
}
function searchBlob(r){
  return [
    r.stem||'', r.point||'', r.paper||'', r.school||'',
    (r.points||[]).join(' '),
    (r.mats||[]).map(function(m){
      return (m.text||'')+' '+(m.tables||[]).map(function(i){ return tblText((r.tables||[])[i]); }).join(' ');
    }).join(' '),
    (r.tables||[]).map(tblText).join(' '),
    (r.subs||[]).map(function(s){ return (s.text||'')+' '+(s.exp||''); }).join(' '),
    r.ans||'', r.exp||''
  ].join(' ');
}
function hitSnippet(r,kw){
  var fields=[
    ['题干',r.stem],['设问',(r.subs||[]).map(function(s){ return s.text; }).join(' ')],
    ['材料',(r.mats||[]).map(function(m){ return m.text; }).join(' ')],
    ['表格',(r.tables||[]).map(tblText).join(' ')],['答案',r.ans],['解析',r.exp]
  ];
  for(var i=0;i<fields.length;i++){
    var t=fields[i][1]||'', p=t.indexOf(kw);
    if(p>=0){
      var a=Math.max(0,p-30), b=Math.min(t.length,p+kw.length+40);
      return {f:fields[i][0], s:(a>0?'…':'')+t.slice(a,b)+(b<t.length?'…':'')};
    }
  }
  return {f:'', s:(r.stem||'').slice(0,66)};
}
function markify(t,kw){
  if(!kw) return esc(t);
  var s=esc(t), k=esc(kw), re=new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'g');
  return s.replace(re,function(m){ return '<mark>'+m+'</mark>'; });
}
function doSearch(kwIn){
  var kw=(kwIn!=null?kwIn:($('searchInput')?$('searchInput').value:'')||'').trim();
  window._lastKw=kw;
  var box=$('searchResult'); if(!box) return;
  if(!kw){ box.innerHTML='<div class="noimg">输入关键词再搜。</div>'; return; }
  /* 搜索以前走 withFull：必须等 9 个详情分片（1.8MB）全部到位才能出结果，
     一旦某片加载失败就永远停在「正在检索…」，连题号都搜不了。
     改为：先用首屏即就绪的精简索引（21KB，含 qid/考点/卷名）即时出结果，
     全量数据到位后再用 doSearchRefresh 补一次精确摘要。 */
  box.innerHTML='<div class="noimg">正在检索…</div>';
  withData(function(){ renderSearchResults(kw); });
}
/* 用当前内存里的数据渲染搜索结果：有全量用全量，否则退回精简索引 */
function renderSearchResults(kw){
  var box=$('searchResult'); if(!box || window._lastKw!==kw) return;
  var up=kw.toUpperCase();
  // 题号简写：M42 / 42 / 0042 都能指向 M0042（抽数字、去前导零后比）。
  var kwNum=/^[a-zA-Z]?\d{1,5}$/.test(kw)?String(parseInt((/\d+/.exec(kw)||['0'])[0],10)):'';
  var full=ALL_READY&&ALL.length;
  var src=full?ALL:(INDEX||[]);
  var numMatch=function(r){
    if(!kwNum) return false;
    var rn=(/\d+/.exec(r.qid||'')||[''])[0];
    return !!rn && String(parseInt(rn,10))===kwNum;
  };
  var res=src.filter(function(r){
    if((r.qid||'').toUpperCase().indexOf(up)>=0) return true;
    if(numMatch(r)) return true;
    if(full) return searchBlob(r).indexOf(kw)>=0;
    // 精简索引：只用现成字段匹配（题干不在索引里，全量到位后会补搜）
    return [r.point,r.paper,r.school,r.lessonName,r.unitName,r.year,r.stage]
      .some(function(v){ return String(v||'').indexOf(kw)>=0; });
  });
  if(!res.length){
    box.innerHTML='<div class="noimg">没找到含「'+esc(kw)+'」的题目，换个关键词试试。</div>';
    return;
  }
  var h='<div class="sec" style="margin-top:20px"><div class="sh"><h2>找到 '+res.length+' 组</h2>'+
    '<span class="rt">点题进入练习</span></div>';
  var LIMIT=60;
  res.slice(0,LIMIT).forEach(function(r){
    var sn=full?hitSnippet(r,kw):{f:'',s:''};
    var brief=sn.s||((r.point?('【'+r.point+'】 '):'')+(r.paper||'')+' · '+(r.lessonName||''));
    h+='<button class="lr" style="width:100%;margin-bottom:8px;align-items:flex-start" onclick="startOne('+r.id+')">'+
      '<span class="ln">'+esc(r.qid)+'</span>'+
      '<span class="lt" style="white-space:normal;line-height:1.7">'+
        (sn.f?'<b style="color:var(--green);font-size:11.5px">【'+sn.f+'】</b>':'')+markify(brief,kw)+'</span>'+
      '<span class="lc">'+esc(r.year+' '+r.stage)+'</span></button>';
  });
  if(res.length>LIMIT){
    h+='<div style="text-align:center;margin-top:8px"><button class="btn gho sm" onclick="searchMore()">加载更多（已显示 '+LIMIT+' / '+res.length+'）</button></div>';
    window._searchRes=res; window._searchShown=LIMIT;
  }
  h+='</div>';
  box.innerHTML=h;
}
/* 全量数据到位后补一次：用完整题干/答案/解析重搜，摘要更精准 */
function doSearchRefresh(){
  var kw=window._lastKw;
  if(kw && $('searchResult')) renderSearchResults(kw);
}
function searchMore(){
  var res=window._searchRes||[], kw=window._lastKw||'', shown=window._searchShown||60;
  var box=$('searchResult'); if(!box) return;
  var more=res.slice(shown,shown+60);
  if(!more.length) return;
  var old=box.querySelector('div[style*="text-align:center"]');
  if(old) old.remove();
  var html='';
  more.forEach(function(r){
    var sn=hitSnippet(r,kw);
    html+='<button class="lr" style="width:100%;margin-bottom:8px;align-items:flex-start" onclick="startOne('+r.id+')">'+
      '<span class="ln">'+esc(r.qid)+'</span>'+
      '<span class="lt" style="white-space:normal;line-height:1.7">'+
        (sn.f?'<b style="color:var(--green);font-size:11.5px">【'+sn.f+'】</b>':'')+markify(sn.s,kw)+'</span>'+
      '<span class="lc">'+esc(r.year+' '+r.stage)+'</span></button>';
  });
  var n=shown+more.length;
  if(n<res.length) html+='<div style="text-align:center;margin-top:8px"><button class="btn gho sm" onclick="searchMore()">加载更多（已显示 '+n+' / '+res.length+'）</button></div>';
  box.insertAdjacentHTML('beforeend',html);
  window._searchShown=n;
}

/* ===================== 8 手册 ===================== */
/* 手册正文 16KB，只有进手册页才需要，首屏不加载 */
var _hbP=null;
function ensureHB(){
  if(window.MHB) return Promise.resolve(window.MHB);
  if(_hbP) return _hbP;
  loading(true,'正在载入手册…');
  _hbP=loadScript('hb.js').then(function(){
    loading(false);
    if(!window.MHB) throw new Error('hb');
    return window.MHB;
  }).catch(function(e){
    loading(false); _hbP=null;
    toast('手册载入失败，请检查网络');
    throw e;
  });
  return _hbP;
}
function renderHandbook(){
  var body=$('hbBody'); if(!body) return;
  /* 构建期已把手册正文静态写进 HTML（data-static="1"）：
     进入手册页无需下载 hb.js、无需拼接渲染，直接可用。 */
  if(body.dataset.static==='1' && body.textContent.trim().length>500){
    body.dataset.done='1'; hbHot(); return;
  }
  if(body.dataset.done){ hbHot(); return; }
  if(!window.MHB){
    /* 理论上走不到：静态内容已在 HTML 里。仅在内容被外部清空时才回退下载。 */
    body.innerHTML='<div class="noimg">正在载入手册…</div>';
    ensureHB().then(function(){ renderHandbook(); }).catch(function(){
      body.innerHTML='<div class="noimg">手册载入失败，请刷新重试。</div>';
    });
    return;
  }
  var HB=window.MHB;
  var h='<div class="sec" style="margin-top:4px">'+
    '<div class="sh"><span class="sn">HB</span><h2>'+esc(HB.title)+'</h2><span class="rt">期末考试版</span></div>'+
    '<p class="ssub">'+esc(HB.sub)+'</p>'+
    '<div class="stats">'+HB.stats.map(function(s){
      return '<div class="st"><div class="n">'+esc(s.n)+'</div><div class="l">'+esc(s.l)+'</div></div>';
    }).join('')+'</div></div>';
  h+='<div class="hbtoc">'+HB.toc.map(function(t){
    return '<a href="javascript:void(0)" onclick="hbJump(\''+t[0]+'\')"><span class="n">第'+t[0]+'章</span><span>'+esc(t[1])+'</span></a>';
  }).join('')+'</div>';
  h+='<div class="hb">';
  HB.chapters.forEach(function(c){
    h+='<div class="hbch" id="hbch-'+c.no+'"><h3><span class="no">第'+c.no+'章</span>'+esc(c.title)+'</h3>'+
      '<p class="lead">'+esc(c.lead)+'</p>'+c.html+'</div>';
  });
  h+='</div>';
  body.innerHTML=h;
  body.dataset.done='1';
  hbHot();
}
function hbJump(no){
  var e=$('hbch-'+no);
  if(e) e.scrollIntoView({behavior:'smooth',block:'start'});
}
function hbHot(){
  var e=$('hbHotList'); if(!e) return;
  var pts=MG.ranks15||[];
  e.innerHTML=pts.map(function(x,i){
    return '<span class="kbd" style="margin:3px 4px 3px 0;padding:3px 9px">'+(i+1)+'. '+esc(x.name)+'（'+x.count+'组）</span>';
  }).join('');
}
function exportHandbookPDF(){
  go('handbook');
  setTimeout(function(){ window.print(); },350);
}

/* ===================== 9 图片放大 ===================== */
var LB={list:[],i:0};

function bindLightbox(){
  document.addEventListener('click',function(e){
    var t=e.target;
    if(t&&t.tagName==='IMG'&&(t.dataset.zoom==='1'||t.closest('.mcard')||t.closest('.tblwrap'))){
      var scope=t.closest('#qzContent')||t.closest('.mcard')||document;
      var imgs=[].slice.call(scope.querySelectorAll('img'))
        .filter(function(im){ return im.src && !/^data:/.test(im.src); });
      if(!imgs.length) return;
      var idx=imgs.indexOf(t);
      openLightbox(imgs,idx<0?0:idx);
      e.preventDefault();
    }
  },false);

  var lb=$('lightbox');
  if(lb){
    lb.addEventListener('click',function(e){
      if(e.target===lb||e.target.classList.contains('lbbg')) closeLightbox();
    });
  }
  document.addEventListener('keydown',function(e){
    var lb2=$('lightbox');
    if(!lb2||!lb2.classList.contains('on')) return;
    if(e.key==='Escape') closeLightbox();
    else if(e.key==='ArrowLeft') stepLightbox(-1);
    else if(e.key==='ArrowRight') stepLightbox(1);
  });
}
function openLightbox(imgs,idx){
  LB.list=imgs; LB.i=idx||0;
  var lb=$('lightbox'); if(!lb) return;
  lb.classList.add('on');
  document.body.style.overflow='hidden';
  paintLightbox();
}
function paintLightbox(){
  var lb=$('lightbox'); if(!lb) return;
  var im=LB.list[LB.i]; if(!im) return;
  var img=$('lbImg');
  img.src=im.currentSrc||im.src;
  img.alt=im.alt||'题目配图';
  $('lbCap').textContent=(LB.i+1)+' / '+LB.list.length+'　'+(im.alt||'');
  var multi=LB.list.length>1;
  $('lbPrev').style.visibility=multi?'visible':'hidden';
  $('lbNext').style.visibility=multi?'visible':'hidden';
  var nat=im.naturalWidth||0;
  var sz=$('lbSize');
  if(nat){ sz.textContent=nat+' × '+(im.naturalHeight||0)+' px'; }
  else{
    /* 原图尚未解码完成：先占位，解码后补上真实像素 */
    sz.textContent='原图';
    img.addEventListener('load',function(){
      if(img.naturalWidth) sz.textContent=img.naturalWidth+' × '+img.naturalHeight+' px';
    },{once:true});
  }
}
function stepLightbox(d){
  if(LB.list.length<2) return;
  LB.i=(LB.i+d+LB.list.length)%LB.list.length;
  paintLightbox();
}
function closeLightbox(){
  var lb=$('lightbox'); if(!lb) return;
  lb.classList.remove('on');
  document.body.style.overflow='';
}

/* ===================== 初始化 ===================== */
/* Service Worker：离线可用 + 二次访问加速。
   注意 sw.js 历来存在但从未注册，等于缓存/离线能力全未启用。 */
function initSW(){
  if(!('serviceWorker' in navigator)) return;
  if(location.protocol!=='https:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  window.addEventListener('load',function(){
    navigator.serviceWorker.register('sw.js',{scope:'./'}).catch(function(){ /* 失败静默，不影响使用 */ });
  });
}

window.addEventListener('DOMContentLoaded',function(){
  initSW();
  bindLightbox();
  hudUpdate();
  /* 索引若已随页面并行到位，直接用；否则用到时再拉 */
  if(window.MINDEX && window.MINDEX.length){ INDEX=window.MINDEX; INDEX_READY=true; enrichIndex(); }

  var r=routeFromHash();
  try{ history.replaceState({r:r},'','#/'+r); }catch(e){}
  paint(r);

  /* 首屏只等 app.js + 11KB 聚合数据，立即出页面；
     索引（约 16KB gz）在空闲时后台预取，点列表/练习时通常已在内存 */
  if(r==='quiz'){ ensureIndex().then(function(){ ensureData().catch(function(){}); }).catch(function(){}); }
  else{
    setTimeout(function(){
      ensureIndex().then(function(){
        /* 用户已打开列表页却没数据时，补一次渲染 */
        if(['points','lessons','schools','cities','marks','search'].indexOf(CUR)>=0) enter(CUR);
        /* 索引到位后再预热手册：此时首屏早已画完，16KB 不抢带宽 */
        warmHandbook();
      }).catch(function(){});
    },600);
  }
});
window.addEventListener('popstate',function(e){
  var n=(e.state&&e.state.r)||routeFromHash();
  paint(n);
});

/* 导出到全局（HTML 里的 onclick 需要） */
window.go=go; window.goBack=goBack; window.openSearch=openSearch;
window.startSeq=startSeq; window.startRandom=startRandom; window.startPoint=startPoint;
window.startLesson=startLesson; window.startStage=startStage; window.startSchool=startSchool;
window.startHot=startHot; window.startOne=startOne; window.showUnit=showUnit;
window.doSearch=doSearch; window.searchMore=searchMore; window.revealAns=revealAns; window.rate=rate;
window.toggleMark=toggleMark; window.prevQ=prevQ; window.nextQ=nextQ;
window.quitQuiz=quitQuiz; window.hbJump=hbJump; window.exportHandbookPDF=exportHandbookPDF;
window.openSchoolList=openSchoolList; window.openMarkPage=openMarkPage;
window.openCityList=openCityList; window.startCity=startCity;
window.copyQid=copyQid; window.hbFromHome=hbFromHome;
window.runGrade=runGrade; window.togglePoint=togglePoint; window.confirmGrade=confirmGrade;
window.closeGrade=closeGrade; window.loadGrade=loadGrade;
window.retrySame=retrySame; window.retryWeak=retryWeak;
window.randomNext=randomNext; window.startOneById=startOneById; window.pickRandom=pickRandom;
window.openLightbox=openLightbox; window.closeLightbox=closeLightbox; window.stepLightbox=stepLightbox;
window.similarHTML=similarHTML; window.ansHTML=ansHTML; window.cardHTML=cardHTML;
window.renderQ=renderQ; window.backToOrigin=backToOrigin; window.getQZ=function(){ return QZ; };
/* 调试/自检接口：供自动化脚本读取内部状态 */
window.getIndex=function(){ return INDEX; }; window.getAll=function(){ return ALL; };
window.ensureIdsAsync=ensureIds; window.ensureIndexAsync=ensureIndex; window.ALLREADY=function(){ return ALL_READY; };

})();