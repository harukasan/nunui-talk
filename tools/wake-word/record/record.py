# Records the nui's own microphone over USB, with the firmware as it is.
# Usage: PORT=/dev/cu.usbmodemXXXX python -u record.py OUTDIR SECONDS PHASE [PHASE...]
# Enters the nui's shell (Ctrl-C), sends record.mrb with PicoModem, then runs
# /home/record.mrb PHASE SECONDS for each phase. Writes OUTDIR/PHASE.pcm
# (16kHz s16le mono) and OUTDIR/PHASE.csv (per-second wake word peaks).
# The phases and what the nui says for each are in record.rb. Needs pyserial.
import sys,os,time,re,struct,base64,zlib
from shell import Shell
import serial
STX=0x02; ACK=0x06
def crc16(d,c=0xFFFF):
    for b in d:
        c^=b<<8
        for _ in range(8): c=((c<<1)^0x1021)&0xFFFF if c&0x8000 else (c<<1)&0xFFFF
    return c
class Sh(Shell):
    def __init__(s):
        p=serial.Serial(); p.port=__import__('os').environ.get('PORT','/dev/ttyACM0'); p.baudrate=115200; p.timeout=0.05; p.dtr=False; p.rts=False; p.open(); s.p=p
        # started upside down the nui is at its shell already; otherwise wait for the boot to end
        b=s.wait_for(b'Watchdog disabled',25) if not os.environ.get('AT_SHELL') else s.wait_for(b'$>',25)
        s.idle(1.0)
        p.write(b'\x03')
        b=s.wait_for(b'$>',30)
        if b'$>' not in b: raise SystemExit('no shell: '+repr(b[-300:]))
        s.idle(0.8)
        p.write(b'\r'); s.idle(0.8)   # the first line after Ctrl-C can be swallowed
        print('shell ready',flush=True)
    def readn(s,n,t=5):
        b=b''; end=time.time()+t
        while len(b)<n and time.time()<end: b+=s.p.read(n-len(b))
        if len(b)<n: raise SystemExit(f'timeout reading {n}')
        return b
    def frame(s,cmd,payload=b''):
        body=bytes([cmd])+payload
        s.p.write(struct.pack('>BH',STX,len(body))+body+struct.pack('>H',crc16(body)))
    def recv(s):
        while s.readn(1)[0]!=STX: pass
        n=struct.unpack('>H',s.readn(2))[0]; rest=s.readn(n+2)
        body=rest[:n]
        if struct.unpack('>H',rest[n:])[0]!=crc16(body): raise SystemExit('crc16 mismatch')
        return body[0],body[1:]
    def put(s,local,remote):
        data=open(local,'rb').read()
        s.idle(0.3); s.p.write(bytes([STX]))
        end=time.time()+5
        while time.time()<end:
            b=s.p.read(1)
            if b and b[0]==ACK: break
        else: raise SystemExit('no ACK from shell')
        time.sleep(0.2)
        s.frame(0x02,struct.pack('>I',len(data))+remote.encode())
        c,p=s.recv()
        if c!=0x82: raise SystemExit(f'FILE_ACK? {c:#x} {p!r}')
        for o in range(0,len(data),480):
            s.frame(0x04,data[o:o+480]); c,p=s.recv()
            if c!=0x84: raise SystemExit(f'CHUNK_ACK? {c:#x} {p!r}')
        c,p=s.recv()
        if c!=0x8F: raise SystemExit(f'DONE_ACK? {c:#x} {p!r}')
        st,crc=struct.unpack('>BI',p[:5])
        if st!=0 or crc!=zlib.crc32(data): raise SystemExit(f'put failed st={st} crc={crc:#x}')
        time.sleep(0.4); s.idle(0.5)
        print(f'put {local} -> {remote} ({len(data)} bytes)',flush=True)

out=sys.argv[1]; sec=int(sys.argv[2]); phases=sys.argv[3:]
os.makedirs(out,exist_ok=True)
sh=Sh()
sh.put(os.path.join(os.path.dirname(os.path.abspath(__file__)),'record.mrb'),'/home/record.mrb')
for ph in phases:
    ph,_,own=ph.partition('='); sec=int(own) if own else int(sys.argv[2])   # PHASE=SECONDS for a time of its own
    print('== phase',ph,time.strftime('%H:%M:%S'),flush=True)
    log=open(f'{out}/{ph}.csv','w',buffering=1); pcm=open(f'{out}/{ph}.pcm','wb')
    log.write('time,sec,word_peak,vad_peak,heard,runs,max_us\n')
    sh.p.write(f'/home/record.mrb {ph} {sec}\r'.encode())
    buf=b''; deadline=time.time()+sec*3+120; done=False
    while time.time()<deadline and not done:
        buf+=sh.read()
        while b'\n' in buf:
            line,buf=buf.split(b'\n',1)
            line=re.sub(rb'\x1b\[[0-9;?]*[A-Za-z]',b'',line).strip().decode('utf-8','replace')
            if line.startswith('P:') and len(line)>10:
                # a log line written into the middle of a chunk cuts it; an odd
                # number of bytes would shift every sample after it
                try:
                    d=base64.b64decode(line[2:],validate=True)
                    if len(d)%2==0: pcm.write(d)
                except Exception: pass
            elif line.startswith('W '):
                # a log line can cut a W line as well
                try: _,k,w,v,h,runs,mx=line.split()
                except ValueError: continue
                h='1' if h=='true' else '0'
                log.write(f'{time.strftime("%H:%M:%S")},{k},{w},{v},{h},{runs},{mx}\n')
                if h=='1': print(time.strftime('%H:%M:%S'),'HEARD word',int(w)/1000,flush=True)
            elif line:
                print(time.strftime('%H:%M:%S'),line[-200:],flush=True)
                if line=='BYE' or 'Error' in line or 'usage' in line: done=True
    pcm.close(); log.close()
    if not done: raise SystemExit('phase did not finish: '+ph)
    sh.idle(1.0)
print('ALL DONE',flush=True)
