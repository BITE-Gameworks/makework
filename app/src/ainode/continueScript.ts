// Carrying on a MiniMax H3 video as a stable-diffusion.cpp script (DGL), which its own video request can't do: the
// video's last frames and their sound are kept as the start of a new one, so its motion and sound go on through the cut.
// The model settles the scene in its first steps, when kept frames are still noise to it, so the first of them is also
// given as the first frame, which it sees clearly from the start.
// Models are named by literals in the script, and its inputs are `tail` (those frames, an AVI) and `prompt`.
export interface ContinueJob {
  // Paths as sd-server sees them.
  model: string; text: string; vae: string; audioVae: string;
  // sd-server's `--backend`, which scripts don't follow: a part loaded elsewhere would be loaded a second time.
  backend: string | null;
  loras: { path: string; weight: number }[];
  width: number; height: number; fps: number;
  // Of the new video, the kept ones included.
  frames: number;
  // Frames kept: 5 and a multiple of 17, as the model's own blocks are.
  overlap: number;
  seed: number;
  // The noise levels of a model made for them, else a count of steps.
  sigmas: number[] | null;
  steps: number;
}
export const minimaxOverlap = 22;
const flowShift = 12;

export function continueScript(job: ContinueJob): string {
  const on = (part: string) => {
    const card = new RegExp(`(?:^|,)${part}=([^,]+)`).exec(job.backend ?? "")?.[1] ?? (job.backend && !job.backend.includes("=") ? job.backend : null);
    return card ? `, backend = ${JSON.stringify(card)}` : "";
  };
  const loras = job.loras.map((l, i) => `    model_${i + 1} = apply_lora(model_${i}, load_lora(${JSON.stringify(l.path)}), weight = ${l.weight.toFixed(4)})\n`).join("");
  const sigmas = job.sigmas ? `tensor::vector([${job.sigmas.map((s) => s.toFixed(9)).join(", ")}], dtype = "f32")`
    : `make_sigmas(predict, latent = base, steps = ${job.steps}, scheduler = "discrete", flow_shift = ${flowShift})`;
  return `fn pack_av(video, audio, pad_value) {
    shape = tensor::shape(video)
    count = tensor::numel(audio)
    tail_channels = math::ceil_div(count, shape[0] * shape[1] * shape[2])
    tail_shape = [shape[0], shape[1], shape[2], tail_channels, 1]
    padded = tensor::pad(tensor::reshape(audio, [count]), [0, math::product(tail_shape) - count], value = pad_value)
    return tensor::concat([video, tensor::reshape(padded, tail_shape)], axis = 3)
}

fn unpack_audio(packed, channels, audio_shape) {
    tail = packed[:, :, :, channels:]
    flat = tensor::reshape(tail, [tensor::numel(tail)])
    return tensor::reshape(flat[:math::product(audio_shape)], audio_shape)
}

fn main(tail, prompt) {
    model_0 = load_dit(${JSON.stringify(job.model)}, family = "minimax_h3"${on("diffusion")})
${loras}    text = load_text_encoder(${JSON.stringify(job.text)}, family = "minimax_h3"${on("te")})
    vae = load_vae(${JSON.stringify(job.vae)}, family = "minimax_h3"${on("vae")})
    audio_vae = load_audio_vae(${JSON.stringify(job.audioVae)}, family = "minimax_h3"${on("vae")})
    rng = make_rng("cuda", seed = ${job.seed})
    fps = ${job.fps}
    audio_scale = ${flowShift / 3}

    before = video::decode(tail, fps_num = fps)
    pixels = image::to_f32(before.video.frames, channels = 3)
    first = pixels[:, :, :1]
    first_latent = vae_to_dit_latents(vae, vae_encode(vae, first, rng = rng))
    kept_video = vae_to_dit_latents(vae, vae_encode(vae, pixels, rng = rng))
    kept_audio = tensor::mul(audio_vae_encode(audio_vae, before.audio.samples, sample_rate = before.audio.sample_rate), audio_scale)

    video_shape = latent_shape(vae, width = ${job.width}, height = ${job.height}, frames = ${job.frames})
    audio_shape = audio_latent_shape(audio_vae, frames = ${job.frames}, fps = fps)
    video_pad = [0, 0, 0, 0, 0, video_shape[2] - tensor::shape(kept_video)[2]]
    audio_pad = [0, audio_shape[0] - tensor::shape(kept_audio)[0]]
    base = pack_av(tensor::pad(kept_video, video_pad), tensor::pad(kept_audio, audio_pad), 0)
    mask = pack_av(tensor::pad(tensor::zeros_like(kept_video), video_pad, value = 1), tensor::pad(tensor::zeros_like(kept_audio), audio_pad, value = 1), 1)

    condition = encode_prompt(text, prompt, width = ${job.width}, height = ${job.height}, media = [first[:, :, 0]])
    predict = predictor(model_${job.loras.length}, condition, audio_length = audio_shape[0], fps = fps, video_sigma_shift = ${flowShift}, ref_latents = [first_latent], keyframe_indices = [0])
    sigmas = ${sigmas}
    start = add_noise(predict, base, tensor::randn_like(base, rng = rng), sigma = sigmas[0])
    latent = sample(start, sigmas, predict = predict, method = "euler", rng = rng, eta = 0, base = base, denoise_mask = mask)

    frames = vae_decode(vae, dit_to_vae_latents(vae, latent[:, :, :, :video_shape[3]]))
    sound = audio_vae_decode(audio_vae, tensor::div(unpack_audio(latent, video_shape[3], audio_shape), audio_scale))
    from = math::floor(${job.overlap} * sound.sample_rate / fps)
    to = math::floor(tensor::shape(frames)[3] * sound.sample_rate / fps)
    video = {frames = frames[:, :, :, ${job.overlap}:], fps_num = fps, fps_den = 1}
    audio = {samples = sound.samples[:, from:to], sample_rate = sound.sample_rate}
    return video::encode(video, audio = audio, format = "avi", quality = 95, trim_audio = true)
}`;
}
