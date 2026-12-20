"""Local packaging checks. These do not replace Android's installer and runtime."""
from pathlib import Path
from zipfile import ZipFile
from struct import unpack_from
import hashlib, zlib
from sign import verify
from dex import mutf

apk=Path('Roomtone.apk')
assert verify(apk.read_bytes())
with ZipFile(apk) as z:
    assert z.testzip() is None
    assert set(z.namelist()) == {'classes.dex','AndroidManifest.xml'}
    xml=z.read('AndroidManifest.xml')
    d=z.read('classes.dex')
assert unpack_from('<HHI',xml)==(3,8,len(xml))
assert 'android.permission.INTERNET'.encode('utf-16le') not in xml
assert d[:8]==b'dex\n038\0' and d[12:32]==hashlib.sha1(d[32:]).digest()
assert mutf(Path('index.html').read_text(encoding='utf-8-sig')) in d
def u(off):return unpack_from('<I',d,off)[0]
assert u(8)==zlib.adler32(d[12:]) and u(32)==len(d) and u(104)+u(108)==len(d)
mp=u(52)
entries=[unpack_from('<HHII',d,mp+4+12*i) for i in range(u(mp))]
assert [e[3] for e in entries]==sorted(set(e[3] for e in entries))
for kind,unused,n,start in entries:
    assert start<len(d) and n>0 and unused==0
    if 1<=kind<=6:assert (n,start)==unpack_from('<II',d,56+(kind-1)*8)
    if kind==0x2001:
        assert n==4
        for _ in range(n):
            start=(start+3)&~3
            regs,ins,outs,tries,debug,size=unpack_from('<4HII',d,start)
            assert regs==16 and ins<=3 and size>0
            start+=16
            pc=0
            targets=[]
            boundaries=set()
            while pc<size:
                boundaries.add(pc)
                opcode=d[start+pc*2]
                if opcode in (0x29,0x34,0x38,0x39):
                    targets.append(pc+unpack_from('<h',d,start+pc*2+2)[0])
                if 0x6e<=opcode<=0x78:
                    assert unpack_from('<H',d,start+pc*2+2)[0]<u(88)
                    pc+=3
                elif 10<=opcode<=17:pc+=1
                else:
                    assert opcode in (0x13,0x16,0x1a,0x1f,0x22,0x23,0x29,0x34,0x38,0x39,0x4d,0x60,0x9c),(pc,hex(opcode),start,d[start+pc*2:start+pc*2+10])
                    pc+=2
            assert pc==size and set(targets)<=boundaries
            start+=size*2
            if tries:
                assert tries==1
                start=(start+3)&~3
                first,count,handler=unpack_from('<IHH',d,start)
                assert first in boundaries and first+count in boundaries and handler==1
                assert d[start+8:start+10]==b'\1\0'
                start+=10
                while d[start]&128:start+=1
                start+=1
print('PASS: APK v2 signature, ZIP, DEX layout, branch targets, embedded UI, manifest header')

