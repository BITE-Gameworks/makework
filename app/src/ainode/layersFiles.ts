// What See-through (layers.ts) is made of: its code at one commit, the Python packages it runs with, and its two models at
// one version each, checked against SHA-256s where Hugging Face gives one.
export const seeThroughCommit = "fc4440db7c076518e313f378e28b1504e9886a95";
export const seeThroughCode = `https://codeload.github.com/shitagaki-lab/see-through/tar.gz/${seeThroughCommit}`;

// uv gets Python and the packages, without touching the computer's own.
export const uvRelease = "https://github.com/astral-sh/uv/releases/download/0.14.0/";
export const uvBuilds: Record<string, { name: string; sha256: string }> = {
  "linux-x64": { name: "uv-x86_64-unknown-linux-gnu.tar.gz", sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9" },
  "win32-x64": { name: "uv-x86_64-pc-windows-msvc.zip", sha256: "4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f" },
};
export const pythonVersion = "3.12";
export const torchIndex = "https://download.pytorch.org/whl/cu128";
export const torchPackages = ["torch==2.8.0+cu128", "torchvision==0.23.0+cu128"];
export const packages = [
  "numpy==2.2.6", "opencv-python-headless==4.13.0.92", "pillow==12.1.1", "pillow-jxl-plugin==1.3.7", "matplotlib==3.9.4", "scikit-learn==1.7.2",
  "scipy==1.15.3", "einops==0.8.2", "transformers==5.0.0", "diffusers==0.37.0", "huggingface-hub==1.7.2", "tokenizers==0.22.2", "accelerate==1.13.0",
  "safetensors==0.7.0", "pycocotools==2.0.11", "psd-tools==1.14.2", "tqdm==4.67.3", "pyyaml==6.0.3",
];

export interface LayersFile { path: string; size: number; sha256?: string }
export interface LayersModel { folder: string; repo: string; revision: string; files: LayersFile[] }
export const layersModels: LayersModel[] = [
  {
    folder: "layers", repo: "layerdifforg/seethroughv0.0.2_layerdiff3d", revision: "4477e6ce529bc6a141732e1a55a4932176db3b89",
    files: [
      { path: "LICENSE", size: 43_567 },
      { path: "NOTICE", size: 2_321 },
      { path: "model_index.json", size: 668 },
      { path: "scheduler/scheduler_config.json", size: 992 },
      { path: "text_encoder/config.json", size: 561 },
      { path: "text_encoder/model.safetensors", size: 246_144_352, sha256: "e4c36502d1f3fca20e6a8db3af2ab8213bb59178a5ff77aab086f0992cd0237d" },
      { path: "text_encoder_2/config.json", size: 571 },
      { path: "text_encoder_2/model.safetensors", size: 1_389_382_688, sha256: "b361da6fb93514411949c779d3abd7684e19900a6e566eaf64ea5a3697b23a21" },
      { path: "tokenizer/merges.txt", size: 524_619 },
      { path: "tokenizer/special_tokens_map.json", size: 585 },
      { path: "tokenizer/tokenizer_config.json", size: 755 },
      { path: "tokenizer/vocab.json", size: 1_059_962 },
      { path: "tokenizer_2/merges.txt", size: 524_619 },
      { path: "tokenizer_2/special_tokens_map.json", size: 574 },
      { path: "tokenizer_2/tokenizer_config.json", size: 906 },
      { path: "tokenizer_2/vocab.json", size: 1_059_962 },
      { path: "trans_vae/config.json", size: 139 },
      { path: "trans_vae/diffusion_pytorch_model.safetensors", size: 210_639_792, sha256: "925ffed4df7b2f57dbb549ac1ef374a26a1ead8d247eaf054dab641f82a8e0b7" },
      { path: "unet/config.json", size: 1_985 },
      { path: "unet/diffusion_pytorch_model.safetensors", size: 8_142_919_672, sha256: "05b5cd5ee2cbd7cd9c23008b7f76918cfc8e75aa0c45e7ce4cd1c741629b8f1d" },
      { path: "vae/config.json", size: 932 },
      { path: "vae/diffusion_pytorch_model.safetensors", size: 167_335_590, sha256: "ce4b137acad050c9072769cfb02fdc6ecb8dc0957586db5f6fab71d18103ccc1" },
    ],
  },
  {
    folder: "depth", repo: "layerdifforg/seethroughv0.0.1_marigold", revision: "4f4ffc46050b6feb764b628859968a26e76e6b6a",
    files: [
      { path: "LICENSE", size: 39_470 },
      { path: "NOTICE", size: 1_909 },
      { path: "model_index.json", size: 499 },
      { path: "scheduler/scheduler_config.json", size: 538 },
      { path: "text_encoder/config.json", size: 556 },
      { path: "text_encoder/model.safetensors", size: 680_820_760, sha256: "305b018799a2e1dba83e9db17654309814ff4212e40b8096b237ce2e3794a132" },
      { path: "tokenizer/merges.txt", size: 524_619 },
      { path: "tokenizer/special_tokens_map.json", size: 460 },
      { path: "tokenizer/tokenizer_config.json", size: 886 },
      { path: "tokenizer/vocab.json", size: 1_059_962 },
      { path: "unet/config.json", size: 1_890 },
      { path: "unet/diffusion_pytorch_model.safetensors", size: 2_426_482_432, sha256: "baf19abcc3b59af0e9a32b19781bf062aa99ced5d6f7d661902b59b0b4e1fb29" },
      { path: "vae/config.json", size: 919 },
      { path: "vae/diffusion_pytorch_model.safetensors", size: 167_335_590, sha256: "8d0c34f57abe50f323040f2366c8e22b941068dcdf53c8eb1d6fafb838afecb7" },
    ],
  },
];
