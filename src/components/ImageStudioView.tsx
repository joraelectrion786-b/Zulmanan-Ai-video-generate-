import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Download,
  Eye,
  Film,
  Image as ImageIcon,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  UserCheck,
  Wand2,
  X,
} from 'lucide-react';
import { apiFetch, assetUrl, uploadStudioFile } from '../lib/api';
import type { CharacterProfile, StudioAsset, TierMode } from '../types';

interface FreeImageStatusResponse {
  available: boolean;
  providers: Array<{
    id: 'ai-horde-sd' | 'pollinations-free' | 'hf-zerogpu-flux-schnell';
    name: string;
    available: boolean;
    pricingConfirmedFree: boolean;
    reason?: string;
  }>;
}

interface ImageStudioViewProps {
  tierMode: TierMode;
  assets: StudioAsset[];
  characters: CharacterProfile[];
  onAssetsChanged: () => void;
  onCharactersChanged: () => void;
  onAnimateImage: (assetId: string) => void;
}

const IMAGE_STYLES = [
  'Realistic Cinematic',
  'Realistic',
  'Cinematic',
  '3D Animation',
  'Documentary',
  'Cartoon',
  'Anime',
  'Nature',
  'Educational',
  'Islamic',
  'Fantasy',
  'Science Fiction',
  'Character',
  'Story Scene',
] as const;

type FreeImageProviderChoice =
  | 'auto'
  | 'ai-horde-sd'
  | 'pollinations-free'
  | 'hf-zerogpu-flux-schnell';

export function ImageStudioView({
  assets,
  characters,
  onAssetsChanged,
  onCharactersChanged,
  onAnimateImage,
}: ImageStudioViewProps) {
  const [imageStyle, setImageStyle] = useState<(typeof IMAGE_STYLES)[number]>('Realistic Cinematic');
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1' | '4:3' | '3:4'>('16:9');
  const [providerId, setProviderId] = useState<FreeImageProviderChoice>('auto');
  const [sourceAssetId, setSourceAssetId] = useState('');
  const [selectedCharIds, setSelectedCharIds] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastGeneratedNote, setLastGeneratedNote] = useState('');
  const [previewImage, setPreviewImage] = useState<StudioAsset | null>(null);
  const [imageStatus, setImageStatus] = useState<FreeImageStatusResponse | null>(null);

  // Character Consistency Form
  const [charName, setCharName] = useState('');
  const [charDesc, setCharDesc] = useState('');
  const [charRefAssetId, setCharRefAssetId] = useState('');
  const [isSavingChar, setIsSavingChar] = useState(false);

  const imageAssets = assets.filter((a) => a.kind === 'image');

  async function refreshImageStatus() {
    try {
      const s = await apiFetch<FreeImageStatusResponse>('/api/free-image/status');
      setImageStatus(s);
    } catch {
      // Ignore transient status error
    }
  }

  useEffect(() => {
    void refreshImageStatus();
  }, []);

  async function handleUploadImage(file: File, assignTo?: 'source' | 'char') {
    setErrorMsg('');
    try {
      const { asset } = await uploadStudioFile(file, file.name);
      onAssetsChanged();
      if (assignTo === 'source') setSourceAssetId(asset.id);
      if (assignTo === 'char') setCharRefAssetId(asset.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Image upload failed.');
    }
  }

  async function runImageGeneration() {
    if (!prompt.trim()) {
      setErrorMsg('Enter an image prompt first.');
      return;
    }
    setErrorMsg('');
    setLastGeneratedNote('');
    setIsGenerating(true);
    try {
      const res = await apiFetch<{
        asset: StudioAsset;
        providerId: string;
        providerName: string;
        modelName: string;
      }>('/api/ai/image', {
        method: 'POST',
        body: JSON.stringify({
          prompt: prompt.trim(),
          style: imageStyle,
          aspectRatio,
          providerId,
          sourceAssetId: sourceAssetId || undefined,
          characterIds: selectedCharIds,
          title: `${imageStyle}: ${prompt.trim().slice(0, 48)}`,
        }),
      });
      setPreviewImage(res.asset);
      setLastGeneratedNote(
        `Generated via ${res.providerName} (${res.asset.width}x${res.asset.height})`
      );
      onAssetsChanged();
      void refreshImageStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Free AI image generation failed.');
      void refreshImageStatus();
    } finally {
      setIsGenerating(false);
    }
  }

  async function handleDeleteImage(id: string) {
    await apiFetch(`/api/assets/${id}`, { method: 'DELETE' });
    if (previewImage?.id === id) setPreviewImage(null);
    onAssetsChanged();
  }

  async function handleCreateCharacter() {
    if (!charName.trim() || !charDesc.trim()) {
      setErrorMsg('Enter character name and appearance description.');
      return;
    }
    setIsSavingChar(true);
    setErrorMsg('');
    try {
      await apiFetch('/api/characters', {
        method: 'POST',
        body: JSON.stringify({
          name: charName,
          appearanceDescription: charDesc,
          referenceAssetId: charRefAssetId,
        }),
      });
      setCharName('');
      setCharDesc('');
      setCharRefAssetId('');
      onCharactersChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save character.');
    } finally {
      setIsSavingChar(false);
    }
  }

  async function handleDeleteCharacter(id: string) {
    await apiFetch(`/api/characters/${id}`, { method: 'DELETE' });
    onCharactersChanged();
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Generator Controls */}
        <div className="xl:col-span-5 space-y-5">
          <div className="p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  Free AI Image Generator
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Real free online AI image generation ($0.00 · no placeholders)
                </p>
              </div>
              <button
                type="button"
                onClick={() => void refreshImageStatus()}
                className="p-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-300"
                title="Refresh free provider status"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            {imageStatus && (
              <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                {imageStatus.providers.map((p) => (
                  <span key={p.id} className={p.available ? 'text-emerald-400' : 'text-amber-400'}>
                    {p.name.split(' (')[0]}: {p.available ? 'Ready' : p.reason || 'Cooldown'}
                  </span>
                ))}
              </div>
            )}

            {/* 7 Supported Visual Styles */}
            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Image Style</label>
              <div className="flex flex-wrap gap-1.5">
                {IMAGE_STYLES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setImageStyle(s)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                      imageStyle === s
                        ? 'bg-indigo-600 border-indigo-500 text-white'
                        : 'bg-[#090A0F] border-white/[0.08] text-slate-400 hover:text-white'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Free AI Provider</label>
                <select
                  value={providerId}
                  onChange={(e) => setProviderId(e.target.value as FreeImageProviderChoice)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  <option value="auto">Auto (Best Available Free)</option>
                  <option value="ai-horde-sd">AI Horde (Community SD Free)</option>
                  <option value="pollinations-free">Pollinations Free Tier</option>
                  <option value="hf-zerogpu-flux-schnell">FLUX.1-schnell (HF ZeroGPU)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Aspect Ratio</label>
                <select
                  value={aspectRatio}
                  onChange={(e) =>
                    setAspectRatio(
                      e.target.value as '16:9' | '9:16' | '1:1' | '4:3' | '3:4'
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  <option value="16:9">16:9 Landscape</option>
                  <option value="9:16">9:16 Portrait</option>
                  <option value="1:1">1:1 Square</option>
                  <option value="4:3">4:3 Standard</option>
                  <option value="3:4">3:4 Poster</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Optional Reference Image (for Visual Continuity)
              </label>
              <select
                value={sourceAssetId}
                onChange={(e) => setSourceAssetId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
              >
                <option value="">None (Generate from prompt & character notes)</option>
                {imageAssets.map((img) => (
                  <option key={img.id} value={img.id}>
                    {img.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">Image Prompt</label>
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe subject, lighting, wardrobe, environment, camera angle..."
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090A0F] border border-white/[0.1] text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            {characters.length > 0 && (
              <div>
                <div className="text-xs text-slate-400 mb-1.5">
                  Attach Character Reference(s)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {characters.map((c) => {
                    const active = selectedCharIds.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() =>
                          setSelectedCharIds((prev) =>
                            active ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                          )
                        }
                        className={`px-2.5 py-1 rounded-md text-xs border ${
                          active
                            ? 'bg-indigo-600/25 border-indigo-500 text-white'
                            : 'bg-[#090A0F] border-white/[0.08] text-slate-400'
                        }`}
                      >
                        {c.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isGenerating || !prompt.trim()}
                onClick={() => void runImageGeneration()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-medium disabled:opacity-50 whitespace-nowrap"
              >
                {isGenerating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Wand2 className="w-4 h-4" />
                )}
                <span>{isGenerating ? 'Generating Real AI Image...' : 'Generate Free Image'}</span>
              </button>

              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 text-xs sm:text-sm font-medium cursor-pointer whitespace-nowrap">
                <Upload className="w-4 h-4" />
                <span>Upload Image</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadImage(f, 'source');
                  }}
                />
              </label>
            </div>

            {lastGeneratedNote && (
              <div className="text-xs text-emerald-400">{lastGeneratedNote}</div>
            )}
          </div>

          {/* Character Consistency Manager */}
          <div className="p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-indigo-400" />
              <h3 className="font-display text-base font-semibold text-white">
                Character Consistency System
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              Save character appearance profiles (face, hair, clothing, props) and reference images
              to maintain consistent visuals across scenes and long videos.
            </p>

            <div className="space-y-2.5">
              <input
                type="text"
                value={charName}
                onChange={(e) => setCharName(e.target.value)}
                placeholder="Character Name (e.g., Captain Tariq)"
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
              />
              <textarea
                rows={2}
                value={charDesc}
                onChange={(e) => setCharDesc(e.target.value)}
                placeholder="Exact appearance: age, clothing, hair, distinctive props, lighting..."
                className="w-full px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
              />
              <div className="flex items-center gap-2">
                <select
                  value={charRefAssetId}
                  onChange={(e) => setCharRefAssetId(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg bg-[#090A0F] border border-white/[0.1] text-xs text-white"
                >
                  <option value="">Optional reference image...</option>
                  {imageAssets.map((img) => (
                    <option key={img.id} value={img.id}>
                      {img.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={isSavingChar}
                  onClick={() => void handleCreateCharacter()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium shrink-0 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" /> Save Profile
                </button>
              </div>
            </div>

            {characters.length > 0 && (
              <div className="divide-y divide-white/[0.06] pt-2">
                {characters.map((c) => (
                  <div
                    key={c.id}
                    className="py-2.5 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {c.reference_asset_id ? (
                        <img
                          src={assetUrl(c.reference_asset_id)}
                          alt={c.name}
                          className="w-10 h-10 rounded-md object-cover border border-white/[0.1] shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-md bg-white/[0.05] flex items-center justify-center shrink-0 text-slate-500">
                          <UserCheck className="w-4 h-4" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-white font-medium">{c.name}</div>
                        <p className="text-slate-400 line-clamp-2">
                          {c.appearance_description}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteCharacter(c.id)}
                      className="p-1.5 text-slate-500 hover:text-rose-400 shrink-0"
                      aria-label="Delete character"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Studio Image Gallery & Live Preview */}
        <div className="xl:col-span-7 p-6 rounded-2xl bg-[#11131B] border border-white/[0.08] space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-white">
              Generated & Uploaded Images ({imageAssets.length})
            </h3>
          </div>

          {isGenerating && (
            <div className="p-8 rounded-xl bg-[#0D0F16] border border-indigo-500/30 flex flex-col items-center justify-center gap-2.5 text-center">
              <Loader2 className="w-7 h-7 animate-spin text-indigo-400" />
              <div className="text-sm font-medium text-white">
                Synthesizing real AI image ({imageStyle} style)...
              </div>
              <p className="text-xs text-slate-400">
                Waiting for verified binary image payload from free provider.
              </p>
            </div>
          )}

          {imageAssets.length === 0 && !isGenerating ? (
            <div className="py-20 text-center space-y-2 border border-dashed border-white/[0.1] rounded-xl">
              <ImageIcon className="w-8 h-8 text-slate-600 mx-auto" />
              <div className="text-sm text-slate-300">No studio images yet</div>
              <p className="text-xs text-slate-500">
                Enter a prompt and pick one of the 7 styles to generate a real AI image.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {imageAssets.map((img) => (
                <div
                  key={img.id}
                  className="rounded-xl overflow-hidden bg-[#0D0F16] border border-white/[0.08] flex flex-col"
                >
                  <div
                    className="aspect-video bg-black overflow-hidden cursor-pointer relative group"
                    onClick={() => setPreviewImage(img)}
                  >
                    <img
                      src={assetUrl(img.id)}
                      alt={img.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-medium text-white truncate">
                        {img.title}
                      </div>
                      {img.width > 0 && (
                        <span className="text-[11px] text-slate-400 font-mono-tabular shrink-0">
                          {img.width}x{img.height}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onAnimateImage(img.id)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium whitespace-nowrap"
                      >
                        <Film className="w-3.5 h-3.5" />
                        <span>Animate into Video</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewImage(img)}
                        className="p-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200"
                        title="Preview image"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <a
                        href={assetUrl(img.id, true)}
                        download
                        className="p-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-slate-200"
                        title="Download image"
                      >
                        <Download className="w-4 h-4" />
                      </a>
                      <button
                        type="button"
                        onClick={() => void handleDeleteImage(img.id)}
                        className="p-2 rounded-lg bg-white/[0.06] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                        title="Delete image"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Full Image Preview Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="w-full max-w-4xl rounded-2xl bg-[#11131B] border border-white/[0.12] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.08]">
              <div className="text-sm font-semibold text-white truncate">
                {previewImage.title}{' '}
                {previewImage.width > 0 && (
                  <span className="font-mono-tabular text-xs text-slate-400 ms-2">
                    ({previewImage.width}x{previewImage.height})
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-black flex items-center justify-center max-h-[70vh] overflow-hidden">
              <img
                src={assetUrl(previewImage.id)}
                alt={previewImage.title}
                className="max-h-[70vh] w-auto object-contain"
              />
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={() => {
                  const id = previewImage.id;
                  setPreviewImage(null);
                  onAnimateImage(id);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
              >
                <Film className="w-3.5 h-3.5" /> Animate into Video
              </button>
              <a
                href={assetUrl(previewImage.id, true)}
                download
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
              >
                <Download className="w-3.5 h-3.5" /> Download Image
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
