import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

/** Limite do supernó: 140 mil caracteres de base64url (~100 KB de imagem). */
const MAX_B64 = 136_000;

export type PickedPhoto = { data: string; mime: string; uri: string };

/**
 * Escolhe uma foto da galeria, recorta quadrado, reduz para 512×512 e comprime (WEBP) até caber no limite.
 * Nada sai do aparelho aqui: a foto só vai para a rede quando o perfil for publicado.
 */
export async function pickProfilePhoto(): Promise<PickedPhoto | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 1 });
  if (r.canceled || !r.assets?.length) return null;
  const a = r.assets[0];
  const s = Math.min(a.width, a.height);
  for (const compress of [0.8, 0.65, 0.5, 0.35, 0.2]) {
    const ctx = ImageManipulator.manipulate(a.uri);
    ctx.crop({ originX: Math.floor((a.width - s) / 2), originY: Math.floor((a.height - s) / 2), width: s, height: s }).resize({ width: 512, height: 512 });
    const img = await ctx.renderAsync();
    const out = await img.saveAsync({ format: SaveFormat.WEBP, compress, base64: true });
    const b64 = (out.base64 ?? '').replace(/^data:[^,]*,/, '');
    const data = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (data && data.length <= MAX_B64) return { data, mime: 'image/webp', uri: `data:image/webp;base64,${b64}` };
  }
  throw new Error('a foto ficou grande demais mesmo comprimida; tente outra');
}
