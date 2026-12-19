"""Build one static land tile (run by GitHub Actions, once per area, not per user).
Output: tiles/<name>/land.png  (R=class, G/B=elevation, 0.1 m units offset +100 m)
        tiles/<name>/meta.json (corner coordinates, sources, licences)
Classes: 0 open, 1 trees, 2 built-up, 3 water, 4 road.
SOURCES BELOW ARE THE SWAP POINTS if the app becomes commercial (see COMMERCIAL.md)."""
import os, sys, json, math, datetime, urllib.request, urllib.parse
import numpy as np, rasterio
from rasterio.warp import reproject, Resampling
from rasterio.transform import from_origin
from pyproj import Transformer
from PIL import Image, ImageDraw

name, lat, lon, half, cell = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5])
zone = int((lon + 180) // 6) + 1
crs = f"EPSG:{32600 + zone}"
to_utm = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
to_ll = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
cx, cy = to_utm.transform(lon, lat)
n = int(2 * half / cell)
x0, y0 = cx - half, cy + half
dst_tf = from_origin(x0, y0, cell, cell)

def tile_id(v, step=3, pad=0):
    return int(math.floor(v / step) * step)

def worldcover_url():  # commercial OK (CC BY 4.0)
    la, lo = tile_id(lat), tile_id(lon)
    t = f"{'N' if la>=0 else 'S'}{abs(la):02d}{'E' if lo>=0 else 'W'}{abs(lo):03d}"
    return f"/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{t}_Map.tif"

def dem_url():  # Copernicus GLO-30 (free licence, notice required)
    la, lo = math.floor(lat), math.floor(lon)
    t = f"{'N' if la>=0 else 'S'}{abs(la):02d}_00_{'E' if lo>=0 else 'W'}{abs(lo):03d}_00"
    return f"/vsicurl/https://copernicus-dem-30m.s3.eu-central-1.amazonaws.com/Copernicus_DSM_COG_10_{t}_DEM/Copernicus_DSM_COG_10_{t}_DEM.tif"

def warp(url, resampling, dtype):
    out = np.zeros((n, n), dtype=dtype)
    with rasterio.open(url) as src:
        reproject(rasterio.band(src, 1), out, dst_transform=dst_tf, dst_crs=crs,
                  resampling=resampling)
    return out

wc = warp(worldcover_url(), Resampling.mode, np.uint8)
cls = np.zeros((n, n), np.uint8)
cls[wc == 10] = 1           # tree cover
cls[wc == 50] = 2           # built-up
cls[wc == 80] = 3           # permanent water
cls[(wc == 20)] = 1         # shrubland counts as low shelter

elev = warp(dem_url(), Resampling.bilinear, np.float32)

# thin tree and brush rows that 10 m land cover misses: Meta + WRI 1 m canopy height (CC BY 4.0, free for commercial use)
def quadkey(lng, lat, z=9):
    x = int((lng + 180) / 360 * 2 ** z); y = int((1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * 2 ** z)
    return "".join(str((1 if x & (1 << (i - 1)) else 0) + (2 if y & (1 << (i - 1)) else 0)) for i in range(z, 0, -1))
chm_cells = 0
try:
    F = 5  # work at 5 m, then count tall 5 m cells inside each map cell
    f = int(round(cell / F)); m5 = n * f
    tf5 = from_origin(x0, y0, cell / f, cell / f)
    h5 = np.zeros((m5, m5), np.float32)
    keys = {quadkey(*to_ll.transform(px, py)) for px in (cx - half, cx + half) for py in (cy - half, cy + half)} | {quadkey(lon, lat)}
    for q in sorted(keys):
        part = np.zeros((m5, m5), np.float32)
        with rasterio.open(f"/vsicurl/https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{q}.tif") as src:
            reproject(rasterio.band(src, 1), part, dst_transform=tf5, dst_crs=crs, resampling=Resampling.average)
        h5 = np.maximum(h5, part); del part
    frac = (h5 >= 2.0).reshape(n, f, n, f).mean(axis=(1, 3)); del h5
    pre = (cls == 1)
    os.makedirs(f"tiles/{name}", exist_ok=True)
    Image.fromarray(np.dstack([(frac * 255).astype(np.uint8), (pre * 255).astype(np.uint8), np.zeros((n, n), np.uint8)])).save(f"tiles/{name}/chm.png")  # for offline tuning of the threshold
    rows = (frac >= 0.40) & (cls == 0)
    cls[rows] = 1; chm_cells = int(rows.sum())
except Exception as ex:
    print("canopy height skipped:", ex)
print("tree/brush cells added from canopy height:", chm_cells)


# thin shelter/trap lines from OpenStreetMap (ODbL): tree rows and hedges (class 1), fences and walls (class 5), ditches and drains (class 6)
def overpass(q):
    req = urllib.request.Request("https://overpass-api.de/api/interpreter", data=urllib.parse.urlencode({"data": q}).encode(),
                                 headers={"User-Agent": "snow-map-tile-builder (github sdafasfegwg/snow-map)"})
    import time
    for k in range(4):
        try: return json.load(urllib.request.urlopen(req, timeout=90))
        except Exception as ex:
            print("overpass retry", k, ex); time.sleep(8 * (k + 1))
    raise RuntimeError("overpass unavailable")
lines = {"tree_hedge": 0, "fence": 0, "ditch": 0}
try:
    w0, s0 = to_ll.transform(cx - half, cy - half); e0, n0 = to_ll.transform(cx + half, cy + half)
    q = f'[out:json][timeout:60];(way["natural"="tree_row"]({s0},{w0},{n0},{e0});way["barrier"~"^(hedge|fence|wall)$"]({s0},{w0},{n0},{e0});way["waterway"~"^(ditch|drain)$"]({s0},{w0},{n0},{e0}););out geom;'
    for way in overpass(q)["elements"]:
        t = way.get("tags", {})
        if t.get("natural") == "tree_row" or t.get("barrier") == "hedge": code, key = 1, "tree_hedge"
        elif t.get("barrier") in ("fence", "wall"): code, key = 5, "fence"
        else: code, key = 6, "ditch"
        img = Image.new("L", (n, n), 0); d = ImageDraw.Draw(img)
        pts = [((to_utm.transform(p["lon"], p["lat"])[0] - x0) / cell, (y0 - to_utm.transform(p["lon"], p["lat"])[1]) / cell) for p in way["geometry"]]
        if len(pts) > 1:
            d.line(pts, fill=255, width=1); cls[(np.array(img) > 0) & (cls == 0)] = code; lines[key] += 1
except Exception as ex:
    print("lines skipped:", ex)
# rider-mapped lines (tools/manual_lines.json) for ditches/fences/hedges that OSM lacks
try:
    for ln in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "manual_lines.json")))["lines"]:
        code, key = {"ditch": (6, "ditch"), "fence": (5, "fence"), "tree_hedge": (1, "tree_hedge")}[ln["kind"]]
        img = Image.new("L", (n, n), 0); d = ImageDraw.Draw(img)
        pts = [((to_utm.transform(lo, la)[0] - x0) / cell, (y0 - to_utm.transform(lo, la)[1]) / cell) for la, lo in ln["points"]]
        d.line(pts, fill=255, width=1); cls[(np.array(img) > 0) & (cls == 0)] = code; lines[key] += 1
except Exception as ex:
    print("manual lines skipped:", ex)
print("shelter lines:", lines)

# roads from OpenStreetMap (ODbL). Optional: tile still builds if Overpass is down.
roads = 0
try:
    w, s = to_ll.transform(cx - half, cy - half); e, nn = to_ll.transform(cx + half, cy + half)
    q = f'[out:json][timeout:60];way["highway"~"motorway|trunk|primary|secondary|tertiary|unclassified|residential|track|service"]({s},{w},{nn},{e});out geom;'
    req = urllib.request.Request("https://overpass-api.de/api/interpreter", data=urllib.parse.urlencode({"data": q}).encode(),
                                 headers={"User-Agent": "snow-map-tile-builder (github sdafasfegwg/snow-map)"})
    data = json.load(urllib.request.urlopen(req, timeout=90))
    img = Image.new("L", (n, n), 0); d = ImageDraw.Draw(img)
    imgM = Image.new("L", (n, n), 0); dM = ImageDraw.Draw(imgM)   # divided/major highways: no snow-trapping ditch
    for way in data["elements"]:
        pts = [((to_utm.transform(p["lon"], p["lat"])[0] - x0) / cell, (y0 - to_utm.transform(p["lon"], p["lat"])[1]) / cell) for p in way["geometry"]]
        if len(pts) > 1:
            (dM if way.get("tags", {}).get("highway") in ("motorway", "motorway_link", "trunk", "trunk_link") else d).line(pts, fill=255, width=1); roads += 1
    m = np.array(img) > 0; mM = np.array(imgM) > 0
    cls[m & (cls == 0)] = 4
    cls[mM & ((cls == 0) | (cls == 4))] = 7   # class 7 = major highway
except Exception as ex:
    print("roads skipped:", ex)

e16 = np.clip((elev + 100) * 10, 0, 65535).astype(np.uint16)
rgba = np.dstack([cls, (e16 >> 8).astype(np.uint8), (e16 & 255).astype(np.uint8), np.full((n, n), 255, np.uint8)])
import os; os.makedirs(f"tiles/{name}", exist_ok=True)
Image.fromarray(rgba, "RGBA").save(f"tiles/{name}/land.png")

def corner(px, py):
    lo, la = to_ll.transform(x0 + px * cell, y0 - py * cell); return [round(lo, 6), round(la, 6)]
meta = {
  "name": name, "size": n, "cellMeters": cell, "built": datetime.date.today().isoformat(),
  "corners": [corner(0, 0), corner(n, 0), corner(n, n), corner(0, n)],  # TL TR BR BL
  "center": [lon, lat],
  "classes": {"0": "open", "1": "trees", "2": "built-up", "3": "water", "4": "road", "5": "fence", "6": "ditch"},
  "stats": {"trees": int((cls == 1).sum()), "builtup": int((cls == 2).sum()), "roadWays": roads, "lines": lines, "canopyHeightCells": chm_cells,
            "elevMin": float(elev.min()), "elevMax": float(elev.max())},
}
json.dump(meta, open(f"tiles/{name}/meta.json", "w"), indent=1)
print(meta["stats"])
