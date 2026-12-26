<?php

declare(strict_types=1);

namespace Vaulter\Board;

use Illuminate\Contracts\Foundation\Application;
use Vaulter\Board\Content\BoardCodec;
use Vaulter\Board\Exchange\BoardExporter;
use Vaulter\Board\Exchange\VsdxArchiveGuard;
use Vaulter\Board\Exchange\VsdxImporter;
use Vaulter\Board\Graph\BoardGraphEngine;
use Vaulter\Board\Handlers\BoardFileHandler;
use Vaulter\Board\Http\BoardProblemResponder;
use Vaulter\Board\Http\BoardRouteLabelSource;
use Vaulter\Board\Operations\BoardOperations;
use Vaulter\Board\Schema\BoardSchema;
use Vaulter\Board\Types\BoardDocumentType;
use Vaulter\Modules\ModuleBindings;

final class BoardBindings implements ModuleBindings
{
    public function register(Application $app): void
    {
        self::bindScopedDefault($app, BoardGraphEngine::class);
        self::bindScopedDefault($app, BoardCodec::class);
        self::bindScopedDefault($app, BoardDocumentType::class);
        self::bindScopedDefault($app, BoardFileHandler::class);
        self::bindScopedDefault($app, BoardRouteLabelSource::class);
        self::bindScopedDefault($app, BoardProblemResponder::class);
        self::bindScopedDefault($app, VsdxArchiveGuard::class);
        self::bindScopedDefault($app, VsdxImporter::class);
        self::bindScopedDefault($app, BoardExporter::class);
        self::bindScopedDefault($app, BoardOperations::class);
        self::bindScopedDefault($app, BoardSchema::class);

        $app->tag([BoardFileHandler::class], ['vaulter.file_handlers', 'vaulter-drive.handlers']);
    }

    public function boot(Application $app): void {}

    /**
     * @param class-string $concrete
     */
    private static function bindScopedDefault(Application $app, string $concrete): void
    {
        if (!$app->bound($concrete)) {
            $app->scoped($concrete);
        }
    }
}
