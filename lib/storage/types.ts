/** Camada de storage abstrata (§4). O resto do sistema só conhece esta interface. */
export interface StorageProvider {
  readonly name: string;
  /** Envia um arquivo local para `key` (caminho lógico de buildStoragePath). Sobrescreve se existir (idempotente). */
  put(key: string, localPath: string, contentType?: string): Promise<void>;
  /** Baixa `key` para `localPath` (stream; não carrega tudo na memória). */
  getToFile(key: string, localPath: string): Promise<void>;
  /** Exclui. Chave inexistente NÃO é erro (idempotente: cleanup pode rodar 2×). */
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Verificação para /api/health. */
  ping(): Promise<void>;
}
