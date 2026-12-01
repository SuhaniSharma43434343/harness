import { isAbsolute, join, resolve } from 'node:path';
import { loadConfig as loadForgeConfig } from '../core/config.mjs';
import { loadProject } from '../core/project.mjs';
import { loadConfig as loadSvConfig } from '../scroll-video/config.mjs';
import { addVideo } from '../scroll-video/project.mjs';
import { DEFAULT_PROVIDER, generateStoryboard, generateVideo } from '../video/generate.mjs';
import { PROVIDERS } from '../video/providers.mjs';
import { parseArgs } from './scroll-video.mjs';

const USAGE = `Usage: forge video <command>
  providers                                   the video providers: free or paid, modes, limits, licence
  generate <project> --prompt "<text>" [--image <file>] [--duration 4] [--aspect 16:9]
           [--resolution 480p] [--provider ${DEFAULT_PROVIDER}] [--name clip] [--allow-paid]
                                              one clip, saved in assets/generated/video/<name>.mp4
  storyboard <project> <scroll video id> [--provider ${DEFAULT_PROVIDER}] [--resolution 480p] [--allow-paid] [--add]
                                              one clip per storyboard beat, each from the last frame of the
                                              one before, joined into one MP4; --add places it in the scroll video
Paid providers run only with --allow-paid. HF_TOKEN in .env (optional) raises the free Spaces' quota.`;

function context(root, name) {
  const { config, env } = loadForgeConfig(root);
  const workspace = isAbsolute(config.workspaceDir) ? config.workspaceDir : join(root, config.workspaceDir);
  loadProject(name, { workspace });
  const pick = (k) => process.env[k] ?? env[k];
  return { workspace, dir: join(workspace, name), token: pick('HF_TOKEN'), keys: { gemini: pick('GEMINI_API_KEY') ?? pick('GOOGLE_API_KEY') } };
}

export async function cmdVideo(root, args) {
  const [sub, ...rest] = args;
  const { pos, flags } = parseArgs(rest);
  try {
    switch (sub) {
      case 'providers':
        for (const p of Object.values(PROVIDERS)) console.log(`${p.id.padEnd(10)} ${p.paid ? 'PAID' : 'free'}  ${p.modes.join('+')}  up to ${p.maxDurationS} s  ${p.name}\n           licence: ${p.licence}`);
        return 0;
      case 'generate': {
        const c = context(root, pos[0]);
        const name = typeof flags.name === 'string' ? flags.name : `clip-${Date.now()}`;
        const r = await generateVideo({
          prompt: typeof flags.prompt === 'string' ? flags.prompt : '',
          image: typeof flags.image === 'string' ? resolve(flags.image) : undefined,
          durationS: flags.duration ? Number(flags.duration) : 4,
          aspectRatio: typeof flags.aspect === 'string' ? flags.aspect : '16:9',
          resolution: typeof flags.resolution === 'string' ? flags.resolution : '480p',
          provider: typeof flags.provider === 'string' ? flags.provider : DEFAULT_PROVIDER,
          out: join(c.dir, 'assets', 'generated', 'video', `${name}.mp4`),
        }, { ...c, project: pos[0], projectDir: c.dir, allowPaid: Boolean(flags['allow-paid']) });
        console.log(JSON.stringify(r, null, 2));
        return r.status === 'done' ? 0 : 1;
      }
      case 'storyboard': {
        const c = context(root, pos[0]);
        const id = pos[1];
        const sv = loadSvConfig(c.dir, id);
        const beats = sv.storyboard?.beats ?? [];
        if (!beats.length) throw new Error(`design/scroll-video/${id}.json has no storyboard beats`);
        const s = sv.storyboard;
        const style = [s.setting && `Setting: ${s.setting}`, s.style?.camera && `Camera: ${s.style.camera}`, s.style?.lighting && `Light: ${s.style.lighting}`, s.style?.mood && `Mood: ${s.style.mood}`, s.subject && `Subject: ${s.subject}`].filter(Boolean).join('. ');
        const provider = typeof flags.provider === 'string' ? flags.provider : DEFAULT_PROVIDER;
        const r = await generateStoryboard(beats.map((b) => ({ id: b.id, prompt: b.action, durationS: b.durationS })), {
          dir: join(c.dir, 'assets', 'generated', 'video'), id, provider,
          aspectRatio: s.aspectRatio ?? '16:9', resolution: typeof flags.resolution === 'string' ? flags.resolution : '480p', style,
          negative: 'cuts, text, captions, logos, watermark, warped hands, extra fingers, morphing, flicker',
        }, { ...c, project: pos[0], projectDir: c.dir, allowPaid: Boolean(flags['allow-paid']) });
        console.log(JSON.stringify({ status: r.status, file: r.file, error: r.error, scenes: r.scenes.map(({ scene, status, seconds, durationS, error }) => ({ scene, status, seconds, durationS, error })) }, null, 2));
        if (r.status !== 'done') return 1;
        if (flags.add) {
          const p = PROVIDERS[provider];
          const added = await addVideo(c.dir, id, { files: [{ path: r.file }], licence: `AI-generated with ${p.model} (${p.name}); ${p.licence}. Not footage of a real event`, tool: p.name, rescale: true });
          console.log(`Placed in the scroll video ${id}: ${added.config.video.width}x${added.config.video.height}, ${added.config.video.durationS} s; scenes rescaled to the clip.`);
        }
        return 0;
      }
      default:
        console.log(USAGE);
        return sub ? 2 : 0;
    }
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}
