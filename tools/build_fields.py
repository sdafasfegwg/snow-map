# Splits farmland into separate fields from summer Sentinel-2 images (crop colour differs field to field), so a whole field can be marked "fenced".
# usage: python tools/build_fields.py dalmeny 52.35 -106.7833 12000 25   (needs tiles/<name>/land.png from build_tile.py)
import sys, json, urllib.request, numpy as np, rasterio
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin
from pyproj import Transformer
from PIL import Image
from scipy import ndimage as ndi
from skimage.segmentation import felzenszwalb
name, lat, lon, half, cell = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
SCALE = float(sys.argv[6]) if len(sys.argv) > 6 else 300
MINSZ = int(sys.argv[7]) if len(sys.argv) > 7 else 150
zone = int((lon + 180) // 6) + 1; crs = f"EPSG:{32600 + zone}"
cx, cy = Transformer.from_crs("EPSG:4326", crs, always_xy=True).transform(lon, lat)
n = int(2 * half / cell); x0, y0 = cx - half, cy + half; tf = from_origin(x0, y0, cell, cell)
land = np.array(Image.open(f"tiles/{name}/land.png"))[:, :, 0]
def warp(url, res, dt):
    out = np.zeros((n, n), dt)
    with rasterio.open(url) as s: reproject(rasterio.band(s, 1), out, dst_transform=tf, dst_crs=crs, resampling=res)
    return out
t = lambda v, step=3: int(v // step * step)
wc_url = f"/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N{t(lat):02d}{'E' if lon>=0 else 'W'}{abs(t(lon)):03d}_Map.tif"
wc = warp(wc_url, Resampling.mode, np.uint8)
s, w, nn, e = lat - half / 111000, lon - half / 68000, lat + half / 111000, lon + half / 68000
def stac(dt):
    body = json.dumps({"collections": ["sentinel-2-l2a"], "bbox": [w, s, e, nn], "datetime": dt, "query": {"eo:cloud_cover": {"lt": 6}}, "limit": 20}).encode()
    r = urllib.request.Request("https://earth-search.aws.element84.com/v1/search", body, {"content-type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=60))["features"]
chans = []
for dt in ["2025-06-20T00:00:00Z/2025-07-05T23:59:59Z", "2025-07-20T00:00:00Z/2025-08-05T23:59:59Z", "2025-08-15T00:00:00Z/2025-08-31T23:59:59Z"]:
    items = [f for f in stac(dt) if f["id"].split("_")[1].startswith(str(zone))]
    day = {}
    for f in items: day.setdefault(f["id"].split("_")[2], []).append(f)
    if not day: continue
    for d in sorted(day, key=lambda k: min(f["properties"]["eo:cloud_cover"] for f in day[k]))[:3]:
        nd = np.full((n, n), np.nan, np.float32)
        for f in day[d]:
            b = {}
            for k in ("red", "nir"):
                a = np.zeros((n, n), np.float32)
                with rasterio.open(f["assets"][k]["href"]) as sr: reproject(rasterio.band(sr, 1), a, dst_transform=tf, dst_crs=crs, resampling=Resampling.average, src_nodata=0)
                b[k] = np.clip(a - 1000, 0, None) / 10000
            v = (b["nir"] > 0) | (b["red"] > 0); q = (b["nir"] - b["red"]) / (b["nir"] + b["red"] + 1e-4)
            m = v & np.isnan(nd); nd[m] = q[m]
        cov = float((~np.isnan(nd)).mean()); print(d, "valid", round(cov, 2))
        if cov >= 0.9: chans.append(nd); break
if len(chans) < 2: raise SystemExit("not enough clear summer images")
st = np.dstack(chans); st = np.where(np.isnan(st), np.nanmean(st, axis=(0, 1)), st)
open_ = (land == 0) | (land == 6)                      # fields = open or ditch cells (not roads, trees, towns, water, highways)
seg = felzenszwalb(st.astype(np.float64), scale=SCALE, sigma=0.6, min_size=MINSZ)
key = seg.astype(np.int64) * 2 + open_                 # segments split wherever roads/trees/etc. cut through them
lab = np.zeros((n, n), np.int32); nxt = 1
for kv in np.unique(key[open_]):
    cc, k = ndi.label((key == kv) & open_); lab[cc > 0] = cc[cc > 0] + nxt - 1; nxt += k
# tiny specks join the neighbouring field
sizes = np.bincount(lab.ravel()); small = sizes < 60; small[0] = False
lab[small[lab]] = 0
idx = ndi.distance_transform_edt(lab == 0, return_distances=False, return_indices=True)
filled = lab[idx[0], idx[1]]; lab = np.where(open_, filled, 0)
ids = np.unique(lab[lab > 0]); remap = np.zeros(lab.max() + 1, np.int32); remap[ids] = np.arange(1, len(ids) + 1); lab = remap[lab]
# land type per field: 0 crop / 1 grass-pasture (usually fenced for cattle) / 2 other
typ = np.zeros(len(ids) + 1, np.uint8)
for i in range(1, len(ids) + 1):
    m = lab == i; c = np.bincount(wc[m], minlength=100); typ[i] = 0 if c[40] >= c[30] else 1
typ[0] = 2
print("fields", len(ids), "median cells", int(np.median(np.bincount(lab.ravel())[1:])), "grass fields", int((typ == 1).sum()))
out = np.dstack([lab >> 8, lab & 255, typ[lab]]).astype(np.uint8)
Image.fromarray(out, "RGB").save(f"tiles/{name}/fields.png")
from skimage.segmentation import find_boundaries
pv = st[:, :, :3] if st.shape[2] >= 3 else np.dstack([st, st[:, :, :1]])
lo, hi = np.percentile(pv, 2, axis=(0, 1)), np.percentile(pv, 98, axis=(0, 1))
pv = (np.clip((pv - lo) / (hi - lo + 1e-6), 0, 1) * 255).astype(np.uint8); bd = find_boundaries(lab, mode="inner")
pv[bd] = [0, 0, 0]; pv[land == 4] = [255, 160, 0]; pv[land == 7] = [255, 0, 0]
Image.fromarray(pv).save(f"tiles/{name}/fields_preview.png")
