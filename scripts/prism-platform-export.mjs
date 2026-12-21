// Node >= 22.18. Offline only. The desktop validator is the final authority.
import { lstatSync, readFileSync } from "node:fs";
import { parseSocial, socialCsv, socialDelta } from "../src/prism-business-social.ts";

const limits={files:30, bytes:1_000_000, rows:1000};
const platforms={
  抖音:{
    cli:"douyin", code:"douyin", id:["视频ID","视频编号","item_id","aweme_id"], link:["视频链接"],
    title:["视频标题"], format:["视频类型"],
    url:/^https:\/\/(?:www\.)?douyin\.com\/(video|note)\/(\d{15,22})\/?$/i,
    pattern:/^\d{15,22}$/,
  },
  小红书:{
    cli:"xhs", code:"xhs", id:["笔记ID","笔记编号","note_id"], link:["笔记链接"],
    title:["笔记标题"], format:["笔记类型"],
    url:/^https:\/\/(?:www\.)?xiaohongshu\.com\/(explore|discovery\/item)\/([a-f0-9]{24})\/?$/i,
    pattern:/^[a-f\d]{24}$/i,
  },
};
const common={
  platform:["平台","平台代码","platform"], id:["作品ID","作品编号"], link:["作品链接","链接","url"],
  title:["作品标题","标题","title"], format:["作品类型","类型","format"], topic:["主题","topic"],
  published:["发布日期","发布时间","首次发布时间","published"], captured:["采集日期","采集时间","captured"],
  likes:["点赞","点赞量","点赞数","获赞数","likes","digg_count"],
  saves:["收藏","收藏量","收藏数","saves","favorites","collect_count"],
  comments:["评论","评论量","评论数","comments","comment_count"],
  origin:["来源","origin"], proof:["凭证编号","proof"], opening:["原作首屏观察"],
  category:["评论分类"], summary:["需求摘要"], commentProof:["评论凭证"],
};
// Accept column names in any order, but no private data or arbitrary extra fields.
function columns(names,platform){
  const matched=new Set();
  return names.map(name=>{
    const key=Object.keys(common).find(k=>[...common[k],...(platforms[platform][k]??[])].includes(name));
    if(!key)throw Error("存在非白名单列，请只保留模板字段，去掉个人、财务及其他列");
    if(matched.has(key))throw Error("表头有重复或同义列，请只保留一列");
    matched.add(key);
    return key;
  });
}
function local(file){
  if(!/\.csv$/i.test(file)||/^(?:\\\\|\/\/|[a-z]+:\/\/)/i.test(file))throw Error("只支持指定的本机 CSV");
  let raw;
  try{
    const info=lstatSync(file);
    if(info.isFile() && info.size<=limits.bytes) raw=readFileSync(file);
  }catch{throw Error("无法读取文件，请核对路径和权限");}
  if(!raw || raw.length>limits.bytes)throw Error("须为 1 MB 以内的普通本机文件");
  try{return new TextDecoder("utf-8",{fatal:true}).decode(raw);}
  catch{throw Error("请另存为 UTF-8 CSV");}
}
function cells(line){
  const out=[];
  const pattern=/(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  while(true){
    const match=pattern.exec(line);
    if(!match||out.length>=18)throw Error("列数、引号或换行异常");
    out.push((match[1]?.replace(/""/g,'"')??match[2]).trim());
    if(!match[3])return out;
  }
}
function metric(value){
  if(!value || /^(?:-|--|—|暂无|未知|N\/A)$/i.test(value))return null;
  if(!/^(?:0|[1-9]\d{0,11}|[1-9]\d{0,2}(?:,\d{3}){1,3})$/.test(value))
    throw Error("互动数据只收非负整数，缩写或估算值请核对原数，无法核实请留空");
  return Number(value.replaceAll(",",""));
}
function date(value,label){
  // Date-only or explicit local Beijing wall time. Never infer a post date from its ID.
  const parts=/^(20\d\d)([-/])(\d{1,2})\2(\d{1,2})(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\+08:00)?)?$/.exec(value??"");
  if(!parts)throw Error("缺少或无法核对"+label+"，请用北京时间和完整年月日");
  return [parts[1],parts[3].padStart(2,"0"),parts[4].padStart(2,"0")].join("-");
}
function convert(row,platform,defaults){
  const p=platforms[platform];
  if(row.platform && ![platform,p.code].includes(row.platform))throw Error("平台不符，请分平台导出");
  const url=row.link && p.url.exec(row.link);
  if(row.link&&!url)throw Error("链接必须是对应平台的完整作品网址，请移除查询参数和片段，不接收短链");
  const id=row.id||url?.[2]||"";
  if(!p.pattern.test(id) || (url && url[2]!==id))throw Error("请核对作品编号与链接，用文本保留完整编号，避免表格截断");
  const inferred=platform==="抖音" && url ? (url[1].toLowerCase()==="video"?"视频":"图文") : "";
  const format=row.format||inferred;
  if(!["视频","图文"].includes(format)||inferred&&inferred!==format)throw Error("请核对原作类型，填写图文或视频");
  for(const [name,value] of Object.entries(defaults)){
    if(row[name]&&row[name]!==value)throw Error("批次参数与表内字段不一致，请拆分处理");
    row[name]=value;
  }
  if(!row.topic||!row.title||!row.origin||!row.proof)throw Error("主题、标题、来源和凭证编号均需提供");
  const data={platform,id:platform==="小红书"?id.toLowerCase():id,format,
    topic:row.topic,title:row.title,published:date(row.published,"发布日期"),captured:date(row.captured,"采集日期"),
    likes:metric(row.likes),saves:metric(row.saves),comments:metric(row.comments),
    origin:row.origin,proof:row.proof,opening:row.opening};
  if(row.category||row.summary||row.commentProof)
    data.demand={category:row.category,summary:row.summary,proof:row.commentProof};
  // Use the same sanitization, day, proof and field limits as the GUI.
  return parseSocial(socialCsv([data]))[0];
}
function parseFile(file,platform,defaults){
  const lines=local(file).trimEnd().split(/\r?\n/);
  const keys=columns(cells(lines.shift()),platform);
  if(!lines.length||lines.length>limits.rows)throw Error("每份文件须为 1 至 1000 行数据");
  return lines.map((line,i)=>{
    try{
      const values=cells(line);
      if(values.length!==keys.length)throw Error("数据列数与表头不一致");
      return convert(Object.fromEntries(keys.map((key,j)=>[key,values[j]])),platform,defaults);
    }catch(e){throw Error(`第 ${i+2} 行 · ${e.message.replace(/^第 2 行 · /,"")}`);}
  });
}
export function platformCli(platform){
  const p=platforms[platform];
  const help=`折光 · ${platform} 只读导入（Node 22.18+）
node scripts/prism-${p.cli}.mjs template
node scripts/prism-${p.cli}.mjs check 文件.csv ...
node scripts/prism-${p.cli}.mjs convert 文件.csv ... > 待导入.csv
可选 --topic 主题 --origin 公开或授权 --captured YYYY-MM-DD --proof 脱敏凭证编号 --existing 历史.csv
只读本机脱敏 CSV，不联网。先核对作品与来源，缺失的互动数留空。请勿重定向到源文件。`;
  try{
    const [mode,...args]=process.argv.slice(2);
    if(!mode||mode==="--help")return console.log(help);
    if(mode==="template")return console.log([platform==="抖音"?"作品ID":"笔记ID",p.format[0],"主题",p.title[0],"发布时间","采集日期","点赞数","收藏数","评论数","来源","凭证编号"].join(","));
    const files=[],defaults={};
    let existing;
    for(let i=0;i<args.length;i++){
      const arg=args[i];
      if(!arg.startsWith("-")){files.push(arg);continue;}
      const k=arg.slice(2),v=args[++i]?.trim();
      if(!["--topic","--origin","--captured","--proof","--existing"].includes(arg)||
        !v||v.startsWith("-")||Object.hasOwn(defaults,k)||(k==="existing"&&existing))throw Error(help);
      if(k==="existing")existing=v;else defaults[k]=v;
    }
    if(!["check","convert"].includes(mode)||!files.length||files.length>limits.files)throw Error(help);
    const known=existing?socialDelta([],parseSocial(local(existing))):[];
    const rows=[];
    for(const [i,file] of files.entries()){
      try{rows.push(...parseFile(file,platform,defaults));}
      catch(e){throw Error(`文件 ${i+1} · ${e.message}`);}
    }
    const delta=socialDelta(known,rows);
    const out=socialCsv(delta);
    if(delta.length>limits.rows||Buffer.byteLength(out)>limits.bytes)throw Error("输出超出桌面导入上限，请分批转换");
    const missing=k=>delta.filter(r=>r[k]===null).length;
    const stats={平台:platform,读取:rows.length,重复:rows.length-delta.length,新增:delta.length,
      新增缺项:{点赞:missing("likes"),收藏:missing("saves"),评论:missing("comments")}};
    if(mode==="check")console.log(JSON.stringify(stats));
    else{
      console.error(JSON.stringify(stats));
      if(delta.length)console.log(out);
      else console.error("没有新增记录，无需导入");
    }
  }catch(e){
    console.error(e.message);
    process.exitCode=1;
  }
}
