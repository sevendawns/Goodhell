"""Optional model installer. Fetch public GGUF weights with resumable range requests."""
import concurrent.futures as futures
import hashlib, time, pathlib, urllib.request, os, threading, sys

root = pathlib.Path(__file__).resolve().parent.parent / "runtime"
root.mkdir(exist_ok=True)
url = "https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf?download=true"
target = root / "qwen3-4b-q4.gguf"
expected = "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597"
length = 2497281120
if "9b" in sys.argv:
    target = root / 'qwen35-9b-q4.gguf'
    url = 'https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main/Qwen3.5-9B-Q4_K_M.gguf?download=true'
    expected = '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8'
    length = 5680522464
if 'vision' in sys.argv:
    target = root / 'qwen35-mmproj-f16.gguf'
    url = 'https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/main/mmproj-F16.gguf?download=true'
    expected = 'f70dc3509053962b0d0d3ee8a7eacebf5d60aa560cad78254ae8698516ae029f'
    length = 918166080
step = 32*1024*1024
partial = target.with_suffix(".gguf.part")
record = target.with_suffix(".progress")
if target.exists():
    if hashlib.file_digest(target.open('rb'),"sha256").hexdigest()==expected: raise SystemExit(0)
    raise RuntimeError("A different file exists at the target")
done = set(map(int,record.read_text().split())) if record.exists() and partial.exists() else set()
if partial.exists() and partial.stat().st_size<length and not record.exists():
    done=set(range(0,partial.stat().st_size//step*step,step))
    record.write_text("".join(str(n)+"\n" for n in sorted(done)))
lock = threading.Lock()
with partial.open('ab') as out: out.truncate(length)
def download(start):
    if start in done: return
    end=min(start+step,length)-1
    for trial in range(6):
        try:
            req=urllib.request.Request(url,headers={"Range": f"bytes={start}-{end}"})
            with urllib.request.urlopen(req,timeout=50) as response:
                if response.headers.get('Content-Range')!=f'bytes {start}-{end}/{length}':
                    raise ValueError(response.headers.get('Content-Range'))
                data=response.read()
                if len(data)!=end-start+1: raise ValueError("Incomplete download")
            with lock:
                with partial.open('r+b') as dest:
                    dest.seek(start)
                    dest.write(data)
                done.add(start)
                with record.open('a') as rec: print(start,file=rec)
                if len(done)%10==0: print(len(done),'blocks ready',flush=True)
            return
        except Exception as err:
            if trial==5: raise
            if trial>=2 or start<step*4: print(start,type(err),str(err)[:100],flush=True)
            time.sleep(2+trial)
with futures.ThreadPoolExecutor(5) as pool: list(pool.map(download,range(0,length,step)))
if hashlib.file_digest(partial.open("rb"),"sha256").hexdigest()!=expected: raise RuntimeError("Model integrity check failed")
os.rename(partial,target)
print('Qwen model ready, SHA-256 verified',flush=True)
