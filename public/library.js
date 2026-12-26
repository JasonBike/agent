import { preview } from './preview.js';
import { compareFiles } from './review.js';
import { chooseProject } from './client/projects.js';

const $=selector=>document.querySelector(selector);
const directory=$('#library');
const list=$('#library-list');
const notice=$('#library-notice');
const compare=$('#file-compare');
const more=$('#library-more');
const picker=$('#library-input');
const query=$('#file-query');
let base, next, request, timer;

function control(title, icon, click) {
  const button=document.createElement('button');
  button.type='button';
  button.title=button.ariaLabel=title;
  button.className='tool-button';
  const glyph=document.createElement('i');
  glyph.className='icon-'+icon;
  button.append(glyph);
  button.onclick=click;
  return button;
}
function comparable(file) {
  return /^(\.docx|\.(txt|md|markdown|html?|js|jsx|ts|tsx|css|py|go|java|rs|json|csv|tsv|sql|xml|log|yaml|yml|swift|cpp|c|sh|toml|vue))$/i.test(file.extension);
}
function setBase(file) {
  base=file;
  compare.hidden=!file;
  compare.replaceChildren();
  if (!file) return;
  compare.append('原版 · '+file.name+'　请选择修改后的文件',control('取消对比','x',()=>setBase(null)));
}
export function installLibrary(attach) {
  function row(file) {
    const item=document.createElement('div');
    const url='/api/uploads/'+file.id+file.extension;
    item.className='file-row';
    const name=document.createElement('button');
    name.className='file-name';
    name.title=file.name;
    const title=document.createElement('strong'), info=document.createElement('small');
    title.textContent=file.name;
    info.textContent=[file.origin==='generated'?'比鲁生成':'我的上传',
      new Date(file.created).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'}),
      Math.max(1,Math.round(file.size/1024))+' KB'].join(' · ');
    name.append(title,info);
    name.onclick=()=>preview(file.name,url);
    const icon=document.createElement('i');
    icon.className='icon-'+(file.extension==='.docx'?'file-text':file.mime.startsWith('image/')?'image':'file');
    item.append(icon,name);
    const project=control('所属项目','folder-open',()=>chooseProject('file',file.id,project));
    project.dataset.conversationMenu='';
    project.setAttribute('aria-expanded','false');
    project.setAttribute('aria-controls','conversation-menu');
    item.append(project);
    if(comparable(file)) item.append(control('版本对比','git-compare',()=>{
      notice.textContent='';
      if(!base) return setBase(file);
      if(base.id===file.id) return setBase(null);
      if((base.extension==='.docx')!==(file.extension==='.docx')) {
        notice.textContent='请同时选择两份 Word，或两份文本文件。';
        return;
      }
      void compareFiles(base,file);
      setBase(null);
    }));
    const download=document.createElement('a');
    download.className='tool-button';
    download.href=url;
    download.download=file.name;
    download.title=download.ariaLabel='下载';
    download.innerHTML='<i class="icon-download"></i>';
    item.append(download,control('引用到对话','message-square-plus',()=>attach(file)));
    return item;
  }
  async function load(append=false) {
    request?.abort();
    const controller=request=new AbortController();
    const params=new URLSearchParams({q:query.value.trim(),origin:$('#file-origin').value,type:$('#file-type').value,offset:append?next:0});
    more.hidden=true;
    notice.textContent='正在加载…';
    try {
      const response=await fetch('/api/files?'+params,{signal:controller.signal});
      if(!response.ok) throw new Error('文件列表暂时不可用');
      const data=await response.json();
      if(controller.signal.aborted)return;
      if(!append) list.replaceChildren();
      list.append(...data.files.map(row));
      next=data.next;
      more.hidden=next===null;
      notice.textContent=list.childElementCount?'点击文件名预览 · 点对比图标依次选择原版和新版':'没有找到文件';
    }catch(error){ if(!controller.signal.aborted)notice.textContent=error.message; }
  }
  directory.ontoggle=()=>{ if(directory.open) void load(); else request?.abort(); };
  more.onclick=()=>load(true);
  query.oninput=()=>{clearTimeout(timer);timer=setTimeout(load,200);};
  for(const field of [$('#file-origin'),$('#file-type')]) field.onchange=()=>load();
  $('#upload-library').onclick=()=>picker.click();
  let uploading;
  picker.onchange=async()=>{
    const files=[...picker.files];picker.value='';
    if(!files.length || uploading)return;
    const controller=uploading=new AbortController();
    $('#upload-library').disabled=true;
    let failed=0;
    try{
      for(const file of files) {
        if(controller.signal.aborted)return;
        notice.textContent='正在上传 '+file.name;
        if(!file.size || file.size>20*1024*1024){ failed++;continue; }
        const response=await fetch('/api/uploads',{method:'POST',body:file,signal:controller.signal,
          headers:{'X-File-Name':encodeURIComponent(file.name),'X-File-Type':file.type}});
        if(!response.ok) failed++;
      }
      query.value=$('#file-origin').value=$('#file-type').value='';
      await load();
      if(failed) notice.textContent=failed+' 个文件未上传，请检查扩展名和大小（最多 20 MB）。';
    }catch{if(!controller.signal.aborted)notice.textContent='上传未完成，请稍后重试。';}
    finally{uploading=null;$('#upload-library').disabled=false;}
  };
  return {
    refresh(){ if(directory.open)void load(); },
    clear(){
      clearTimeout(timer);
      request?.abort();uploading?.abort();
      directory.open=false;
      list.replaceChildren();notice.textContent='';
      query.value=$('#file-origin').value=$('#file-type').value='';
      setBase(null);
    },
  };
}
