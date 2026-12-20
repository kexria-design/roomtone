"""Small two-pass assembler for the framework-only Android shell."""
from struct import pack,pack_into
import hashlib,zlib
def H(*v):return pack('<'+'H'*len(v),*(x&65535 for x in v))
def W(*v):return pack('<'+'I'*len(v),*v)
def u(n):return bytes([n]) if n<128 else bytes([128|(n&127)])+u(n>>7)
def mutf(s):
 raw=s.encode('utf-16le')
 return u(len(raw)//2)+''.join(chr(int.from_bytes(raw[i:i+2],'little')) for i in range(0,len(raw),2)).encode('utf8','surrogatepass').replace(b'\0',b'\xc0\x80')+b'\0'
def short(t):return 'L' if t[0] in 'L[' else t
def proto(ret,args):return (ret,tuple(args))
class Code:
 def __init__(self):
  self.ops=[];self.labels={};self.pc=0;self.tries=[]
 def emit(self,*words):
  self.ops.append((self.pc,words));self.pc+=len(words)
 def label(self,s):self.labels[s]=self.pc
 def const(self,r,n):self.emit(0x13+r*256,n)
 def string(self,r,s):self.emit(0x1a+r*256,('s',s))
 def new(self,r,t):self.emit(0x22+r*256,('t',t))
 def cast(self,r,t):self.emit(0x1f+r*256,('t',t))
 def branch(self,op,r,label):self.emit(op+r*256,('b',label))
 def call(self,kind,owner,name,ret,args,regs,out=None):
  m=('m',(owner,name,proto(ret,args)))
  assert len(regs)==(kind!='s')+sum(2 if t in ('J','D') else 1 for t in args),(name,regs)
  op={'v':110,'d':112,'s':113,'i':114,'p':111}[kind]
  if len(regs)>5:
   assert list(regs)==list(range(regs[0],regs[0]+len(regs)))
   self.emit(op+6+len(regs)*256,m,regs[0])
  else:self.emit(op+(regs[4]*256 if len(regs)==5 else 0)+len(regs)*4096,m,sum(r<<(4*i) for i,r in enumerate(regs[:4])))
  if out!=None:self.emit((12 if short(ret)=='L' else 11 if ret in ('J','D') else 10)+256*out)
 def binary(self,ids,ins):
  words=[]
  for pc,line in self.ops:
   for item in line:
    if isinstance(item,tuple):
     k,x=item;item=self.labels[x]-pc if k=='b' else ids[k][x]
    words.append(item)
  b=H(16,ins,8,len(self.tries))+W(0,len(words))+H(*words)
  if self.tries:
   assert len(self.tries)==1
   start,end,catch=map(self.labels.get,self.tries[0])
   b+=H(0)*(len(words)%2)+W(start)+H(end-start,1)+b'\x01\x00'+u(catch)
  return b
def assemble(classes,methods):
 pools={k:set() for k in 'stm'}
 pools['m'].update(methods);pools['t'].add('Landroid/os/Build$VERSION;');pools['s'].add('SDK_INT')
 for c in methods.values():
  for _,line in c.ops:
   for item in line:
    if isinstance(item,tuple) and item[0]!='b':pools[item[0]].add(item[1])
 pools['p']=set()
 for owner,name,p in pools['m']:
  pools['p'].add(p);pools['s'].add(name);pools['t'].update([owner,p[0],*p[1]])
 pools['s'].update(pools['t'])
 def sig(p):return short(p[0])+''.join(map(short,p[1]))
 pools['s'].update(map(sig,pools['p']))
 ids={}
 for k in 'stpm':
  key=(lambda m:(m[0],m[1],ids['p'][m[2]])) if k=='m' else (lambda x:x.encode('utf-16be'))
  if k=='p':key=lambda p:p
  ids[k]={x:i for i,x in enumerate(sorted(pools[k],key=key))}
 S,T,P,M=map(ids.get,'stpm')
 offset=112;sections=[(0,1,0)];tables=[]
 for code,n,size in [(1,len(S),4),(2,len(T),4),(3,len(P),12),(4,1,8),(5,len(M),8),(6,len(classes),32)]:
  tables.extend([n,offset if n else 0])
  if n:sections.append((code,n,offset))
  offset+=n*size
 buf=bytearray(offset)
 def align():buf.extend(bytes(-len(buf)%4))
 def put(data):pos=len(buf);buf.extend(data);return pos
 sections.append((0x2002,len(S),len(buf)))
 head=b''.join(W(put(mutf(s))) for s in S)+b''.join(W(S[t]) for t in T)
 args={a:0 for _,a in P if a};align()
 sections.append((0x1001,len(args),len(buf)))
 for a in args:
  align();args[a]=put(W(len(a))+H(*(T[t] for t in a)))
 head+=b''.join(W(S[sig(p)],T[p[0]],args.get(p[1],0)) for p in P)
 head+=H(T['Landroid/os/Build$VERSION;'],T['I'])+W(S['SDK_INT'])
 head+=b''.join(H(T[o],P[p])+W(S[n]) for o,n,p in M)
 align();sections.append((0x2001,len(methods),len(buf)));offs={}
 for m in sorted(methods,key=M.get):
  align();offs[m]=put(methods[m].binary(ids,1+len(m[2][1])))
 sections.append((0x2000,len(classes),len(buf)))
 for o,parent in sorted(classes.items()):
  ms=[m for m in offs if m[0]==o];data=u(0)*2+u(1)+u(len(ms)-1)
  for direct in (True,False):
   prev=0
   for m in ms:
    if (m[1]=='<init>')==direct:
     data+=u(M[m]-prev)+u(65537 if direct else 1)+u(offs[m]);prev=M[m]
  head+=W(T[o],1,T[parent],0,0xffffffff,0,put(data),0)
 assert len(head)==offset-112
 buf[112:offset]=head;align();mp=len(buf);sections.append((0x1000,1,mp))
 put(W(len(sections))+b''.join(W(*row) for row in sections))
 buf[:8]=b'dex\n038\0';buf[32:112]=W(len(buf),112,0x12345678,0,0,mp,*tables,len(buf)-offset,offset)
 buf[12:32]=hashlib.sha1(buf[32:]).digest();buf[8:12]=W(zlib.adler32(buf[12:]))
 return bytes(buf)

