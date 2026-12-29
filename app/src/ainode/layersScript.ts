// Runs See-through (layers.ts) on one picture: `run.py <code> <models> <picture> <out> <seed> <offload>`. It tells how far
// it is in lines of its own on standard output, and writes the layers with a list of them, back to front.
export const progressMark = "makework-progress ";
export const listFile = "layers.json";

export const layersScript = `import json, os, sys
code, models, picture, out, seed, offload = sys.argv[1:7]
os.environ["HF_HUB_OFFLINE"] = "1"
sys.path.insert(0, code)

def tell(stage, share):
    print("${progressMark}" + json.dumps({"stage": stage, "share": share}), flush=True)

tell("loading", 0)
from contextlib import contextmanager
from diffusers import DiffusionPipeline
from PIL import Image
from utils import inference_utils as see
from utils.torch_utils import seed_everything

# The passes in the order they run: the share of the whole each starts and ends at.
passes = iter([("body", 0.08, 0.48), ("head", 0.5, 0.88), ("depth", 0.9, 0.97)])

@contextmanager
def progress_bar(self, iterable=None, total=None):
    stage, start, end = next(passes, ("depth", 0.97, 0.97))
    class Bar:
        done = 0
        def update(self, n=1):
            self.done += n
            tell(stage, start + (end - start) * min(1, self.done / max(1, total or 1)))
    tell(stage, start)
    yield Bar()

DiffusionPipeline.progress_bar = progress_bar

resolution = 1280
seed = int(seed)
options = {"save_dir": out, "seed": seed, "group_offload": offload == "1"}
seed_everything(seed)
see.apply_layerdiff(picture, os.path.join(models, "layers"), resolution=resolution, **options)
see.apply_marigold(picture, os.path.join(models, "depth"), resolution=768, **options)
made = os.path.join(out, os.path.splitext(os.path.basename(picture))[0])
see.further_extr(made, rotate=False, save_to_psd=False, tblr_split=True)

# It works on the picture made square and scaled: back to the picture's own pixels.
width, height = Image.open(picture).size
side = max(width, height)
scale = side / resolution
left, top = (side - width) // 2, (side - height) // 2
folder = os.path.join(made, "optimized")
with open(os.path.join(folder, "info.json"), encoding="utf8") as f:
    parts = json.load(f)["parts"]
layers = []
for name, part in sorted(parts.items(), key=lambda p: -p[1]["depth_median"]):
    x1, y1, x2, y2 = part["xyxy"]
    layers.append({
        "name": name, "file": os.path.join(folder, name + ".png"),
        "x": x1 * scale - left, "y": y1 * scale - top, "width": (x2 - x1) * scale, "height": (y2 - y1) * scale,
    })
with open(os.path.join(out, "${listFile}"), "w", encoding="utf8") as f:
    json.dump({"width": width, "height": height, "layers": layers}, f)
tell("saving", 1)
`;
