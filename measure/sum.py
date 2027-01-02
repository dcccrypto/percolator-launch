# python3 -I sum.py press.jsonl : the middle of each part, by target and kind
import json,sys,statistics as s
R=[json.loads(l) for l in open(sys.argv[1])]; R=[r for r in R if r.get("ev")=="press"]
f=lambda v:f"{s.median(v):.2f} ({min(v):.2f}-{max(v):.2f})" if v else "-"
print("| target | kind | n | press to wallet | signed to sent | sent to filled | press to filled without the wallet | page says | bad |"); print("|---|---|---|---|---|---|---|---|---|")
for k in dict.fromkeys((r["name"],r["kind"]) for r in R):
    g=[r for r in R if (r["name"],r["kind"])==k]; ok=[r for r in g if r["filled"] is not None and r["sent"] is not None and r["ask"] is not None]
    print("|",k[0],"|",k[1],"|",len(ok),"|",f([r["ask"] for r in ok]),"|",f([r["sent"]-r["signed"] for r in ok]),"|",f([r["filled"]-r["sent"] for r in ok]),"|",f([r["filled"]-(r["signed"]-r["ask"]) for r in ok]),"|",f([r["own"]["total"]/1000 for r in ok if r.get("own")]),"|",len(g)-len(ok),"|")
