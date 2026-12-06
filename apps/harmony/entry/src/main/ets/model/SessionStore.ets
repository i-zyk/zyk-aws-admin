import { util } from '@kit.ArkTS';
import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';

const SESSION_ALIAS = 'gitspace-session';
const ASSET_NOT_FOUND = 24000002;

export class SessionStore {
  private encoder: util.TextEncoder = new util.TextEncoder();

  private locator(): asset.AssetMap {
    const locator: asset.AssetMap = new Map();
    locator.set(asset.Tag.ALIAS, this.encoder.encodeInto(SESSION_ALIAS));
    return locator;
  }

  async read(): Promise<string> {
    const query = this.locator();
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const assets = await asset.query(query);
      const secret = assets[0]?.get(asset.Tag.SECRET) as Uint8Array | undefined;
      if (!secret) {
        return '';
      }
      const decoder = util.TextDecoder.create('utf-8');
      return decoder.decodeToString(secret, { stream: false });
    } catch (error) {
      if ((error as BusinessError).code === ASSET_NOT_FOUND) {
        return '';
      }
      throw new Error('无法读取设备上的登录状态。');
    }
  }

  async write(cookie: string): Promise<void> {
    const data = this.locator();
    data.set(asset.Tag.SECRET, this.encoder.encodeInto(cookie));
    data.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    try {
      await asset.add(data);
    } catch {
      throw new Error('无法安全保存登录状态。');
    }
  }

  async clear(): Promise<void> {
    try {
      await asset.remove(this.locator());
    } catch (error) {
      if ((error as BusinessError).code !== ASSET_NOT_FOUND) {
        throw new Error('无法清除设备上的登录状态。');
      }
    }
  }
}
