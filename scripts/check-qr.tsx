import React from '../apps/desktop/node_modules/react/index.js';
import {renderToStaticMarkup} from '../apps/desktop/node_modules/react-dom/server.node.js';
import {Resvg} from '@resvg/resvg-js';
import {QRCodeReader,RGBLuminanceSource,HybridBinarizer,BinaryBitmap} from '@zxing/library';
import {PairingQr} from '../apps/desktop/renderer/components/PairingQr';
import assert from 'node:assert/strict';
const invite='lyra://pair/'+Buffer.from(JSON.stringify({id:'a'.repeat(64),key:'b'.repeat(44),fingerprint:'c'.repeat(64),name:'Ubuntu laptop',address:'https://192.168.1.100:53328',platform:'linux'})).toString('base64url');
for(const size of [280,360,720]){
 const html=renderToStaticMarkup(<PairingQr value={invite}/>);const svg=html.slice(html.indexOf('<svg'),html.indexOf('</svg>')+6);
 const image=new Resvg(svg.replace('<svg','<svg xmlns="http://www.w3.org/2000/svg"'),{fitTo:{mode:'width',value:size}}).render();
 const pixels=image.pixels;const lum=new Uint8ClampedArray(image.width*image.height);for(let i=0;i<lum.length;i++)lum[i]=(pixels[i*4]*306+pixels[i*4+1]*601+pixels[i*4+2]*117)>>10;
 const decoded=new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(lum,image.width,image.height)))).getText();
 assert.equal(decoded,invite);console.log(`Styled QR decoded at ${size}px`);
}
