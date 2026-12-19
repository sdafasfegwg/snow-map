// Snow drift model v1. Runs on the phone, no server, no AI tokens. Pure maths over a static land tile.
// Tunable numbers live in PARAMS (to be tuned later from rider feedback taps).
(function(root){
const DIRS=[[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]]; // step toward wind source: N,NE,E,SE,S,SW,W,NW
const CAP=1000;
const PARAMS={keepCold:0.8,keepWarm:0.3,tCold:-5,tMild:0,thrCold:20,thrMild:30,thrWarm:40,
  hourlyMove:0.08,shelterM:150,terrain:0.25,fullDriftFrac:0.4,ditch:0.8,hollow:0.5,hwyKeepOutM:400,hwyDitchM:100,hwyWindC:0.15};
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const kern=r=>(Math.min(r,3)/3)*Math.exp(-Math.max(0,r-3)/10); // r in 10 m units

// One-time work per tile: land classes, elevation, and distance to the nearest tree/town upwind for 8 directions.
function prepare(rgba,n,cell){
  const N=n*n,cls=new Uint8Array(N),elev=new Float32Array(N),obst=new Uint8Array(N);
  for(let i=0;i<N;i++){cls[i]=rgba[4*i];elev[i]=(rgba[4*i+1]*256+rgba[4*i+2])/10-100;obst[i]=(cls[i]===1||cls[i]===2||cls[i]===5)?1:0;}
  // road ditches (open cells next to a road) and hollows (lower than the open ground around them) collect snow
  const ditch=new Uint8Array(N),hollow=new Float32Array(N);
  for(let y=1;y<n-1;y++)for(let x=1;x<n-1;x++){const i=y*n+x;
    if(cls[i]===6||cls[i]===0&&(cls[i-1]===4||cls[i+1]===4||cls[i-n]===4||cls[i+n]===4))ditch[i]=1;}
  for(let y=3;y<n-3;y++)for(let x=3;x<n-3;x++){const i=y*n+x;if(obst[i])continue;
    let sm=0,c=0;for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){const j=i+dy*n+dx;if(!obst[j]){sm+=elev[j];c++;}}
    if(c>12){const h=sm/c-elev[i];if(h>0.4)hollow[i]=Math.min(h/1.5,1);}}
  // towns and farmyards: built-up cells plus a 100 m margin. Not rideable, so no spots and no colour there.
  const town=new Uint8Array(N),tr=Math.max(1,Math.round(100/cell));
  {const rowd=new Uint8Array(N);
   for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(cls[y*n+x]===2)for(let d=-tr;d<=tr;d++){const xx=x+d;if(xx>=0&&xx<n)rowd[y*n+xx]=1;}
   for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(rowd[y*n+x])for(let d=-tr;d<=tr;d++){const yy=y+d;if(yy>=0&&yy<n)town[yy*n+x]=1;}}
  // Major highways (class 7). They have no snow-trapping ditch, and the raised road bank and ramps fake hollows and shelter, so within
  // hwyDitchM there is no ditch or hollow bonus at all. Wind scours highways: when the wind has moved a real share of the snow
  // (pred.c >= hwyWindC) nothing drifts within hwyKeepOutM, so no spots and no colour there. In calm, snowy weather they stay allowed.
  const hwy=new Uint8Array(N),hr=Math.ceil(PARAMS.hwyKeepOutM/cell),dr=Math.ceil(PARAMS.hwyDitchM/cell);
  for(let i=0;i<N;i++)if(cls[i]===7){const x=i%n,y=(i-x)/n;
    for(let dy=-hr;dy<=hr;dy++){const yy=y+dy;if(yy<0||yy>=n)continue;for(let dx=-hr;dx<=hr;dx++){const xx=x+dx,d2=dx*dx+dy*dy;if(xx<0||xx>=n||d2>hr*hr)continue;
      hwy[yy*n+xx]=1;if(d2<=dr*dr){ditch[yy*n+xx]=0;hollow[yy*n+xx]=0;}}}}
  const du=[];
  for(let k=0;k<8;k++){
    const [dx,dy]=DIRS[k],step=Math.round((dx&&dy?1.4142:1)*cell),a=new Uint16Array(N);
    const y0=dy>0?n-1:0,y1=dy>0?-1:n,ys=dy>0?-1:1,x0=dx>0?n-1:0,x1=dx>0?-1:n,xs=dx>0?-1:1;
    for(let y=y0;y!==y1;y+=ys)for(let x=x0;x!==x1;x+=xs){
      const i=y*n+x;if(obst[i]){a[i]=0;continue;}
      const nx=x+dx,ny=y+dy;
      if(nx<0||ny<0||nx>=n||ny>=n){a[i]=CAP;continue;}
      const v=a[ny*n+nx];a[i]=v>=CAP?CAP:Math.min(CAP,v+step);
    }
    du.push(a);
  }
  return {n,N,cell,cls,elev,obst,du,ditch,hollow,town,hwy};
}

// hours: [{t:'2026-12-18T14:00',snow:cm,temp:C,wind:km/h,dir:deg wind comes FROM}] oldest first, up to now.
function simulate(hours,P=PARAMS){
  const dmax={};hours.forEach(h=>{const d=h.t.slice(0,10);dmax[d]=Math.max(dmax[d]===undefined?-99:dmax[d],h.temp);});
  let pool=0,hard=0.3;const W=new Float64Array(8),Wp=new Float64Array(8);
  for(const h of hours){
    // surface hardness 0..1: wind packs it, fresh snow buries it, thaw then freeze crusts it, cold calm settles it slowly
    {const sn=h.snow||0,wv=h.wind||0;hard*=Math.max(0,1-Math.min(1,sn*0.25));if(wv>20)hard+=Math.min(0.10,(wv-20)/200)*(1-hard);hard+=(h.temp>-1?0.015:0.003)*(1-hard);}
    const dm=dmax[h.t.slice(0,10)];
    pool*=Math.pow(dm<0?P.keepCold:P.keepWarm,1/24);
    pool+=h.snow||0;
    {const s=(((h.dir%360)+360)%360)/45,k0=Math.floor(s)%8,f=s-Math.floor(s),e=Math.pow((h.wind||0)/25,2);Wp[k0]+=e*(1-f);Wp[(k0+1)%8]+=e*f;} // wind exposure pattern, used when little snow has moved
    const thr=dm<P.tCold?P.thrCold:dm<P.tMild?P.thrMild:P.thrWarm;
    const w=clamp((h.wind-thr+10)/30,0,1);
    if(w>0&&pool>0.01){
      const m=pool*w*P.hourlyMove;pool-=m;
      const s=(((h.dir%360)+360)%360)/45,k0=Math.floor(s)%8,f=s-Math.floor(s);
      W[k0]+=m*(1-f);W[(k0+1)%8]+=m*f;
    }
  }
  return {W,pool,Wp,hard};
}

// H = regional snow depth in cm from the weather model. Pattern comes from the drift model, total from H.
function predict(prep,sim,H,traps=[],P=PARAMS){
  const {n,N,du,elev,obst,cls,ditch,hollow}=prep;let W=sim.W;const R=new Float32Array(N),sc=new Float32Array(N);
  let sumW=0;for(let k=0;k<8;k++)sumW+=W[k];
  const trueSum=sumW;
  if(sumW<1e-3&&sim.Wp){W=sim.Wp;sumW=0;for(let k=0;k<8;k++)sumW+=W[k];}
  let wconc=0;if(sumW>0)for(let k=0;k<8;k++)wconc=Math.max(wconc,(W[k]+W[(k+1)%8])/sumW);
  const off=5;
  for(let k=0;k<8&&sumW>1e-6;k++){
    if(W[k]<1e-6)continue;const [dx,dy]=DIRS[k],a=du[k];
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const i=y*n+x;if(obst[i])continue;const d=a[i];
      if(d<=P.shelterM){
        const ux=clamp(x+dx*off,0,n-1),uy=clamp(y+dy*off,0,n-1);
        const terr=1+P.terrain*clamp((elev[uy*n+ux]-elev[i])/2,-1,1); // lee of a rise = more
        R[i]+=W[k]*kern(d/10)*terr;
      }else sc[i]+=W[k];
    }
  }
  if(sumW>1e-6)for(let i=0;i<N;i++)if(!obst[i]&&(ditch[i]||hollow[i]>0)){R[i]+=sumW*(P.ditch*ditch[i]+P.hollow*hollow[i]);sc[i]*=0.3;}
  // riders' own pins mark known drift traps the land data cannot see (fences, small tree lines)
  if(sumW>1e-6)for(const t of traps)for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){
    const x=t.x+dx,y=t.y+dy,dd=Math.sqrt(dx*dx+dy*dy);if(x<0||y<0||x>=n||y>=n||dd>4)continue;
    const j=y*n+x;if(!obst[j]){R[j]+=sumW*0.6*(1-dd/5);sc[j]*=0.2;}}
  const c=clamp(trueSum/(P.fullDriftFrac*Math.max(H,1)),0,1); // little wind-moved snow = little pattern
  const vals=[];for(let i=0;i<N;i++)if(!obst[i]&&R[i]>0)vals.push(R[i]);
  vals.sort((a,b)=>a-b);const p97=vals.length?vals[Math.floor(vals.length*0.97)]:1;
  const depth=new Float32Array(N),firm=new Float32Array(N),dn=new Float32Array(N);
  let sum=0,cnt=0;
  for(let i=0;i<N;i++){
    if(obst[i])continue;
    const s=sumW>1e-6?sc[i]/sumW:0;sc[i]=s;
    const d=p97>0?R[i]/p97:0;dn[i]=d;
    depth[i]=c*(s*3.5+(1-s)*(8+20*Math.pow(Math.min(d,1.5),0.8)))+(1-c)*8;
    if(cls[i]===0||cls[i]===4||cls[i]===7){sum+=depth[i];cnt++;}
  }
  const scale=cnt&&sum>0?H/(sum/cnt):0;let max=0;
  for(let i=0;i<N;i++){
    if(obst[i]){depth[i]=0;continue;}
    depth[i]=Math.min(depth[i]*scale,4*H+4);if(depth[i]>max)max=depth[i];
    let md=CAP;for(let k=0;k<8;k++)if(du[k][i]<md)md=du[k][i];
    const near=clamp(1-md/60,0,1);
    firm[i]=clamp((0.25+0.6*(sim.hard===undefined?0.5:sim.hard))+c*(0.4*sc[i]+0.2*Math.min(dn[i],1.5))-0.35*near,0.05,1);
  }
  return {depth,firm,dn,sc,H,max,n,N,c,W,sumW,traps,wconc,hard:sim.hard};
}

function firmWord(f){return f<0.35?'soft, deep':f<0.6?'packed':'wind-hard';}

// How sure the model is about one spot (0.1 to 0.92). Not validated against riding yet, so never shown as certain.
function confidence(prep,pred,x,y){
  const {n,du,ditch,hollow}=prep,i=y*n+x,W=pred.W;
  let kb=0,best=-1;for(let k=0;k<8;k++){const v=W[k]+W[(k+1)%8];if(v>best){best=v;kb=k;}}
  const sh=pred.sumW>1e-6&&(du[kb][i]<=120||du[(kb+1)%8][i]<=120),dit=ditch[i]>0,hol=hollow[i]>0;
  const pin=(pred.traps||[]).some(t=>(t.x-x)**2+(t.y-y)**2<=25),edge=Math.min(x,y,n-1-x,n-1-y)<6;
  const mech=Math.min(1,0.45*sh+0.2*dit+0.2*hol+0.35*pin);
  const c=clamp(0.10+0.28*pred.c+0.12*pred.wconc+0.25*mech+0.10*Math.min(pred.dn[i],1)-(edge?0.15:0),0.1,0.85);
  const why=[];if(sh)why.push('sheltered by trees or buildings upwind');if(dit)why.push('road ditch');if(hol)why.push('hollow that collects snow');if(pin)why.push('your pin is here');
  return {conf:c,why};
}

// Best drift pockets, at least minSepM apart.
function spots(prep,pred,count=40,minSepM=120){
  const {n,cell,obst}=prep,idx=[],windy=pred.c>=PARAMS.hwyWindC;
  for(let i=0;i<pred.N;i++)if(!obst[i]&&!prep.town[i]&&!(windy&&prep.hwy[i])&&pred.dn[i]>=0.3)idx.push(i);
  idx.sort((a,b)=>pred.dn[b]-pred.dn[a]);
  const sep=minSepM/cell,out=[];
  for(const i of idx){
    const x=i%n,y=(i/n)|0;
    if(out.some(o=>(o.x-x)**2+(o.y-y)**2<sep*sep))continue;
    const cf=confidence(prep,pred,x,y);
    out.push({x,y,cm:Math.round(pred.depth[i]),firm:pred.firm[i],word:firmWord(pred.firm[i]),conf:cf.conf,why:cf.why});
    if(out.length>=count)break;
  }
  return out;
}

const RAMPS={
  depth:[[150,205,255],[90,165,255],[50,120,255],[106,76,255],[176,32,255]],
  score:[[20,92,84],[30,170,120],[120,214,90],[240,226,80],[255,170,60]],
  firm:[[110,195,255],[170,215,235],[255,214,170],[255,160,100],[230,105,55]]
};
function blur3(a,n){
  const o=new Float32Array(a.length);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){let s=0,c=0;
    for(let dy=-1;dy<=1;dy++){const yy=y+dy;if(yy<0||yy>=n)continue;for(let dx=-1;dx<=1;dx++){const xx=x+dx;if(xx<0||xx>=n)continue;s+=a[yy*n+xx];c++;}}
    o[y*n+x]=s/c;}
  return o;
}
// mode: 'score' (good riding: deep and soft), 'depth', 'firm'. Smoothed so it reads as a soft glow, not noise.
function colorize(prep,pred,mode='score'){
  const {N,n,obst,town,hwy}=prep,windy=pred.c>=PARAMS.hwyWindC,H=Math.max(pred.H,0.5),out=new Uint8ClampedArray(N*4);
  if(pred.H<0.4)return out;
  let t=new Float32Array(N),m=new Float32Array(N);
  for(let i=0;i<N;i++){if(obst[i]||town[i]||(windy&&hwy[i]))continue;m[i]=1;
    t[i]=mode==='depth'?pred.depth[i]/(H*2.2):mode==='firm'?pred.firm[i]:0.55*Math.min(pred.depth[i]/(H*2.5),1)+0.45*(1-pred.firm[i]);
    t[i]=clamp(t[i],0,1);}
  for(let p=0;p<2;p++){t=blur3(t.map((v,i)=>v*m[i]),n);m=blur3(m,n);}
  const R=RAMPS[mode]||RAMPS.score;
  for(let i=0;i<N;i++){
    if(obst[i]||m[i]<0.05)continue;
    const v=clamp(t[i]/m[i],0,1)*4,j=Math.min(3,Math.floor(v)),f=v-j,a=R[j],b=R[j+1];
    out[4*i]=a[0]+(b[0]-a[0])*f;out[4*i+1]=a[1]+(b[1]-a[1])*f;out[4*i+2]=a[2]+(b[2]-a[2])*f;
    out[4*i+3]=Math.round(255*clamp(m[i]*1.3,0,1)*(0.4+0.4*(v/4)));
  }
  return out;
}

// inverse of pixelToLonLat (flat approximation, fine over 12 km)
function lonLatToPixel(c,n,lng,lat){ // exact inverse of pixelToLonLat (bilinear), solved by Newton steps; the old flat version drifted ~50 m over 24 km
  const m=(u,v,a)=>(1-u)*(1-v)*c[0][a]+u*(1-v)*c[1][a]+u*v*c[2][a]+(1-u)*v*c[3][a];
  let u=0.5,v=0.5;
  for(let k=0;k<12;k++){
    const x=m(u,v,0),y=m(u,v,1),ex=lng-x,ey=lat-y,h=1e-5;
    const ux=(m(u+h,v,0)-x)/h,uy=(m(u+h,v,1)-y)/h,vx=(m(u,v+h,0)-x)/h,vy=(m(u,v+h,1)-y)/h,det=ux*vy-uy*vx;
    u+=(ex*vy-ey*vx)/det;v+=(ux*ey-uy*ex)/det;
  }
  return {x:Math.floor(u*n),y:Math.floor(v*n)};
}
function pixelToLonLat(c,n,x,y){
  const u=(x+0.5)/n,v=(y+0.5)/n,m=(a,b)=>(1-u)*(1-v)*c[0][a]+u*(1-v)*c[1][a]+u*v*c[2][a]+(1-u)*v*c[3][a];
  return [m(0),m(1)];
}
// Road stretches riders say have NO snow-trapping ditch (raised bank, flat field beyond). Points are [lat,lon]. Turns off the road-ditch bonus within radiusM.
const NO_DITCH_LINES=[{name:'Highway 305, west corner to Hwy 12',pts:[[52.31760,-106.7675],[52.31764,-106.67759]]},
 {name:'Highway 12',pts:[[52.50006,-106.67572],[52.39106,-106.67581],[52.32611,-106.67576],[52.31662,-106.67577],[52.30401,-106.67573],[52.29793,-106.67567],[52.29423,-106.67552],[52.28849,-106.67459],[52.27972,-106.67134],[52.27596,-106.67062],[52.25,-106.67062],[52.21153,-106.6707]]}];
function suppressDitch(prep,corners,lines=NO_DITCH_LINES,radiusM=60){
  const {n,cell,ditch}=prep,r=Math.ceil(radiusM/cell);let cut=0;
  for(const L of lines)for(let k=0;k+1<L.pts.length;k++){
    const a=lonLatToPixel(corners,n,L.pts[k][1],L.pts[k][0]),b=lonLatToPixel(corners,n,L.pts[k+1][1],L.pts[k+1][0]),steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)));
    for(let t=0;t<=steps;t++){const cx=Math.round(a.x+(b.x-a.x)*t/steps),cy=Math.round(a.y+(b.y-a.y)*t/steps);
      for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){const x=cx+dx,y=cy+dy;if(x<0||y<0||x>=n||y>=n||dx*dx+dy*dy>r*r)continue;const i=y*n+x;if(ditch[i]){ditch[i]=0;cut++;}}}}
  return cut;
}
// Road stretches riders say DO trap snow (ditch plus a fence between ditch and field; deep but NARROW drifts). Points are [lat,lon]. Turns on the ditch bonus within radiusM, both sides.
const TRAP_LINES=[{name:'Road at 52.261 N, west of Hwy 12 (ditch + fence, very good drifts)',pts:[[52.26124,-106.76302],[52.26078,-106.70392]]},
 {name:'Dalmeny Road, N-S south of Hwy 305 (small highway with real ditches, patchy good snow)',pts:[[52.31452,-106.77044],[52.26124,-106.76302]]}];
function addTraps(prep,corners,lines=TRAP_LINES,radiusM=25){
  const {n,cell,ditch,obst,town}=prep,r=Math.ceil(radiusM/cell);let add=0;
  for(const L of lines)for(let k=0;k+1<L.pts.length;k++){
    const a=lonLatToPixel(corners,n,L.pts[k][1],L.pts[k][0]),b=lonLatToPixel(corners,n,L.pts[k+1][1],L.pts[k+1][0]),steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)));
    for(let t=0;t<=steps;t++){const cx=Math.round(a.x+(b.x-a.x)*t/steps),cy=Math.round(a.y+(b.y-a.y)*t/steps);
      for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){const x=cx+dx,y=cy+dy;if(x<0||y<0||x>=n||y>=n||dx*dx+dy*dy>r*r)continue;const i=y*n+x;if(!ditch[i]&&!obst[i]&&!town[i]){ditch[i]=1;add++;}}}}
  return add;
}
root.SnowModel={addTraps,TRAP_LINES,RAMPS,suppressDitch,NO_DITCH_LINES,PARAMS,prepare,simulate,predict,spots,colorize,pixelToLonLat,lonLatToPixel,firmWord};
if(typeof module!=='undefined')module.exports=root.SnowModel;
})(typeof window!=='undefined'?window:globalThis);
