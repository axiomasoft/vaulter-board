<?php

declare(strict_types=1);

namespace Vaulter\Board;

use Packman\Attributes\Api;
use Packman\Extensions\Concerns\Composition\ContributesToSlots;
use Packman\Extensions\Contracts\Composition\WithSlots;
use Packman\Extensions\Contracts\Persistence\WithSchema;
use Packman\Plugins\Contracts\Registry\ExtensionPlugin;
use Packman\Plugins\Data\Plugin\PluginManifest;
use Packman\Plugins\Laravel\PluginRegistrar;
use Vaulter\Board\Console\RecoverBoardJobs;
use Vaulter\Board\Handlers\BoardFileHandler;
use Vaulter\Board\Http\BoardRouteLabelSource;
use Vaulter\Board\Schema\BoardSchema;
use Vaulter\Board\Schema\BoardSchemaSets;
use Vaulter\Board\Types\BoardDocumentType;
use Vaulter\Contracts\Routing\RouteLabelSource;
use Vaulter\Documents\Contracts\DocumentType;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Modules\Activation;
use Vaulter\Modules\ModuleId;
use Vaulter\Modules\PluginModuleSpec;
use Vaulter\Modules\WithModuleRuntime;

#[Api(since: '1.0')]
final class BoardModule implements ExtensionPlugin, WithModuleRuntime, WithSchema, WithSlots
{
    use ContributesToSlots;

    public function manifest(): PluginManifest
    {
        return new PluginManifest(
            id: 'vaulter.'.$this->id()->value,
            version: '1.0.0',
            requires: array_map(
                static fn (string $id): string => 'vaulter.'.$id,
                array_keys($this->requires()),
            ),
        );
    }

    public function register(PluginRegistrar $registrar): void {}

    public function moduleRuntime(): PluginModuleSpec
    {
        return new PluginModuleSpec(
            plugin: self::class,
            protocolVersion: $this->version(),
            requires: $this->requires(),
            routes: [dirname(__DIR__).'/routes/board.php'],
            commands: [RecoverBoardJobs::class],
            bindings: [BoardBindings::class],
        );
    }

    public function id(): ModuleId
    {
        return new ModuleId('board');
    }

    public function version(): string
    {
        return '1.0';
    }

    public function activation(): Activation
    {
        return Activation::Auto;
    }

    /** @return array<string, string> */
    public function requires(): array
    {
        return [
            'core' => '^1.0',
            'drive' => '^1.0',
            'documents' => '^1.0',
            'media' => '^1.0',
        ];
    }

    public function migrationPath(): string
    {
        return dirname(__DIR__).'/database/migrations';
    }

    public function tablePrefix(): string
    {
        return 'v_';
    }

    /** @return list<string> */
    public function tableNouns(): array
    {
        return app(BoardSchema::class)->entities();
    }

    /** @return list<class-string> */
    public function schemaSetProviders(): array
    {
        return [BoardSchemaSets::class];
    }

    /** @return list<class-string> */
    public function schemaComponents(): array
    {
        return [BoardSchema::class];
    }

    /** @return list<array{slot: class-string, id: string, implementation: class-string, key?: string}> */
    public function slotContributions(): array
    {
        return [
            [
                'slot' => DocumentType::class,
                'id' => 'board.type.board',
                'implementation' => BoardDocumentType::class,
                'key' => BoardDocumentType::KEY,
            ],
            [
                'slot' => FileHandler::class,
                'id' => 'board.file-handler.board',
                'implementation' => BoardFileHandler::class,
                'key' => BoardFileHandler::KEY,
            ],
            [
                'slot' => RouteLabelSource::class,
                'id' => 'board.routes',
                'implementation' => BoardRouteLabelSource::class,
            ],
        ];
    }
}
