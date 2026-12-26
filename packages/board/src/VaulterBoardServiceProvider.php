<?php

declare(strict_types=1);

namespace Vaulter\Board;

use Illuminate\Support\ServiceProvider;
use Override;
use Packman\Attributes\Api;
use Vaulter\Modules\OffersModules;

/**
 * Vaulter Board — registers the whiteboard and diagrams module with Vaulter's kernel.
 */
#[Api(since: '1.0')]
final class VaulterBoardServiceProvider extends ServiceProvider
{
    use OffersModules;

    #[Override]
    public function register(): void
    {
        if ($this->moduleProviderRegistered()) {
            return;
        }

        $this->mergeConfigFrom(dirname(__DIR__).'/config/vaulter-board.php', 'vaulter-board');
        $this->offerModule(BoardModule::class);
    }

    public function boot(): void
    {
        if ($this->moduleProviderBooted()) {
            return;
        }

        $this->markModuleProviderBooted();
    }
}
