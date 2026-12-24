"""Windows process-tree benchmark. Requires pywin32, psutil, FFmpeg and Node."""
import sys, os, time, json, subprocess, pathlib, shutil
import win32job as job, win32process as proc, win32event, psutil
P = pathlib.Path
base, trial, work = map(P, sys.argv[1:4])
work.mkdir(parents=True,exist_ok=True)
def measure(args):
    group=job.CreateJobObject(None,'vita-'+str(time.time_ns()))
    start=time.perf_counter()
    h,t,pid,_=proc.CreateProcess(None,subprocess.list2cmdline(args),None,None,False,4,None,None,proc.STARTUPINFO())
    job.AssignProcessToJobObject(group,h)
    tree=psutil.Process(pid); proc.ResumeThread(t)
    peak=0
    while win32event.WaitForSingleObject(h,15)==258:
        rss=0
        try: processes=[tree]+tree.children(recursive=True)
        except psutil.Error: break
        for process in processes:
            try: rss+=process.memory_info().rss
            except psutil.Error: pass
        peak=max(peak,rss)
    win32event.WaitForSingleObject(h,-1)
    if proc.GetExitCodeProcess(h): raise RuntimeError(args)
    info=job.QueryInformationJobObject(group,job.JobObjectBasicAccountingInformation)
    return [round((info['TotalUserTime']+info['TotalKernelTime'])/1e7,4),round(peak/2**20,2),round(time.perf_counter()-start,3)]
def hashes(path):
    return subprocess.check_output(['ffmpeg','-v','error','-i',path,'-map','0:v','-f','framehash','-'])
for n in range(int(sys.argv[4])):
    for case in sys.argv[5:] or ['still','video','rotate','swap']:
        results=[]
        for idx in ([0,1] if n%2==0 else [1,0]):
            root=[base,trial][idx]
            out=work/f'{case}-{idx}.mp4'
            cache=work/f'cache-{n}-{idx}-{("rotate" if case=="swap" else case)}'
            stats=measure([shutil.which('node'),'bench/compare-render.mjs',root,case,cache,out,work])
            print(json.dumps([n,case,idx,*stats]),flush=True)
            results.append(hashes(out))
        assert results[0]==results[1] and len([l for l in results[0].splitlines() if not l.startswith(b'#')])==24,case
