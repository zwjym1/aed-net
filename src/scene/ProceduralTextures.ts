import * as THREE from 'three';
import { createMulberry32 } from '../core/mulberry32';

function paint(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

export function facadeTexture(): THREE.CanvasTexture {
  return paint(1024, 512, c => {
    const random = createMulberry32(31);
    c.fillStyle = '#cd937b';
    c.fillRect(0,0,1024,512);
    for (let y=0;y<512;y+=8) for (let x=y%16 ? -8 : 0;x<1024;x+=16) {
      c.fillStyle = ['#a14e37','#a55842','#94432f','#b26147'][Math.floor(random()*4)];
      c.fillRect(x,y,15,7);
    }
    for (let y=0;y<512;y+=256) {
      c.fillStyle = '#e1cdaf'; c.fillRect(0,y,1024,11);
      c.fillStyle = '#683326'; c.fillRect(0,y+11,1024,6);
      for (let x=38;x<1024;x+=256) {
        c.fillStyle = '#e6d8c3'; c.fillRect(x,y+46,180,146);
        c.fillStyle = '#452d28'; c.fillRect(x+5,y+51,170,136);
        const lit = random()>.33;
        const glass = c.createLinearGradient(0,y+57,0,y+180);
        glass.addColorStop(0,lit?'#fff6c6':'#9fc2d0');
        glass.addColorStop(1,lit?'#edac63':'#334c61');
        c.fillStyle = glass;
        for (let i=0;i<3;i++) {
          c.fillRect(x+10+i*55,y+56,50,32);
          c.fillRect(x+10+i*55,y+93,50,89);
        }
        c.fillStyle = '#632e22'; c.fillRect(x-7,y+196,194,8);
        c.fillStyle = '#fff1d5'; c.fillRect(x-7,y+188,194,9);
      }
    }
  });
}

export function trackTexture(): THREE.CanvasTexture {
  return paint(2048,1024,c => {
    c.scale(2048/176.91,1024/92.52);
    c.translate(88.455,46.26);
    c.strokeStyle = '#ffece1'; c.lineWidth = .13;
    for (let i=8;i>=0;i--) {
      const r = 36.5+i*1.22;
      c.beginPath();
      c.arc(42.195,0,r,-Math.PI/2,Math.PI/2);
      c.arc(-42.195,0,r,Math.PI/2,1.5*Math.PI);
      c.closePath();
      c.fillStyle = i===0?'#438750':i%2?'#cd4936':'#be392c';
      c.fill(); c.stroke();
    }
    c.fillStyle = '#ffffff';
    for (let i=0;i<8;i++) {
      c.fillRect(42,36.5+i*1.22,.16,1.22);
      c.font = 'bold 1px sans-serif'; c.fillText(String(i+1),40.7,37.5+i*1.22);
      c.fillRect(-42+3.83*i,-37.72-i*1.22,.16,1.22);
    }
    pitch(c,false);
  });
}

function pitch(c: CanvasRenderingContext2D, basketball: boolean) {
  const x = basketball?14:52.5, y = basketball?7.5:34;
  if (!basketball) for (let i=0;i<10;i++) {
    c.fillStyle = i%2?'#60a458':'#52964e'; c.fillRect(-x+10.5*i,-y,10.5,68);
  }
  c.lineWidth = basketball?.1:.23;
  c.strokeStyle = '#fffaf0';
  c.strokeRect(-x,-y,2*x,2*y);
  c.beginPath(); c.moveTo(0,-y); c.lineTo(0,y); c.stroke();
  c.beginPath(); c.arc(0,0,basketball?1.8:9.15,0,2*Math.PI); c.stroke();
  for (let i=0;i<2;i++) {
    c.rotate(Math.PI);
    if (basketball) {
      c.fillStyle = '#d6774d'; c.fillRect(-x,-2.45,5.8,4.9);
      c.strokeRect(-x,-2.45,5.8,4.9);
      c.beginPath(); c.arc(-8.2,0,1.8,0,2*Math.PI); c.stroke();
      c.beginPath(); c.arc(-12.425,0,6.75,-Math.PI/2,Math.PI/2); c.stroke();
    } else {
      c.strokeRect(-x,-20.16,16.5,40.32); c.strokeRect(-x,-9.16,5.5,18.32);
      c.beginPath(); c.arc(-41.5,0,9.15,-.92,.92); c.stroke();
    }
  }
}

export function pitchTexture(basketball: boolean) {
  return paint(1024,512,c => {
    c.fillStyle = basketball?'#318b99':'#539451'; c.fillRect(0,0,1024,512);
    c.translate(512,256); c.scale(1024/(basketball?30:105),512/(basketball?17:68));
    pitch(c,basketball);
  });
}
