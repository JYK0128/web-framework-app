import { type DynamicModule, Module, type Provider } from '@nestjs/common';

import type { FileStorageAdapter, FileStorageModuleOptions } from '#file-storage/file-storage.interface';
import { FileStorageService } from '#file-storage/file-storage.service';

@Module({})
export class FileStorageModule {
  static forRoot(adapters: FileStorageModuleOptions, providers: Provider[] = []): DynamicModule {
    const adapterTypes = [...new Set(Object.values(adapters))];
    const adapterEntries = Object.entries(adapters);

    return {
      module: FileStorageModule,
      global: true,
      providers: [
        ...providers,
        ...adapterTypes,
        {
          provide: FileStorageService,
          useFactory: (...instances: FileStorageAdapter[]) => new FileStorageService(
            new Map(adapterEntries.map(([name, adapter]) => [name, instances[adapterTypes.indexOf(adapter)]])),
          ),
          inject: adapterTypes,
        },
      ],
      exports: [FileStorageService],
    };
  }
}
