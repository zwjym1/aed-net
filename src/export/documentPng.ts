import {designTokens} from '../ui/designTokens'

// 建议单与取机卡共用屏幕上的文字，按实际字宽换行，长清单不截断。
export function documentPng(filename:string,text:string,onDownload:()=>void){
 const canvas=document.createElement('canvas')
 canvas.width=1240
 const ctx=canvas.getContext('2d')!,{bg,ink,accent}=designTokens.color
 const lines:{text:string,y:number,font:string,color:string}[]=[]
 let y=80
 for(const raw of text.split('\n')){
  if(/^\|[-:| ]+\|$/.test(raw))continue
  if(!raw){y+=16;continue}
  const heading=raw.startsWith('#'),size=raw.startsWith('# ')?44:heading?35:29
  ctx.font=`${heading?700:400} ${size}px "Microsoft YaHei",sans-serif`
  let line=''
  const flush=()=>{lines.push({text:line,y,font:ctx.font,color:heading?accent.optimal:ink.primary});y+=size*1.65;line=''}
  for(const char of raw.replace(/^#+ /,'').replace(/^\||\|$/g,'')){
   if(ctx.measureText(line+char).width>canvas.width-144)flush()
   line+=char
  }
  flush()
 }
 canvas.height=Math.ceil(y+80)
 ctx.fillStyle=bg.surface;ctx.fillRect(0,0,canvas.width,canvas.height)
 ctx.strokeStyle=accent.optimal;ctx.lineWidth=5;ctx.strokeRect(28,28,canvas.width-56,canvas.height-56)
 ctx.textBaseline='top'
 for(const line of lines){ctx.fillStyle=line.color;ctx.font=line.font;ctx.fillText(line.text,72,line.y)}
 canvas.toBlob(blob=>{
  if(!blob){alert('图片过长，请下载文字版。');return}
  const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=filename;link.click();onDownload()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
 },'image/png')
}
