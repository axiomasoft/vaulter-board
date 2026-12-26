<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Route;
use Vaulter\Board\Http\BoardCommentController;
use Vaulter\Board\Http\BoardController;
use Vaulter\Board\Http\BoardExchangeController;
use Vaulter\Configuration\RoutesOptions;

$prefix = config('vaulter-board.prefix', 'api/vaulter-board/v1');

Route::prefix(is_string($prefix) ? $prefix : 'api/vaulter-board/v1')
    ->name('vaulter.board.v1.')
    ->middleware(app(RoutesOptions::class)->authenticatedMiddleware())
    ->where([
        'drive' => '[A-Za-z0-9_-]+',
        'node' => '[A-Za-z0-9_-]+',
        'comment' => '[0-9a-fA-F-]+',
    ])
    ->group(static function (): void {
        Route::post('drives/{drive}/boards', [BoardController::class, 'store'])->name('boards.store');
        Route::post('drives/{drive}/boards/import-vsdx', [BoardExchangeController::class, 'importVsdx'])->name('boards.import_vsdx');
        Route::get('boards/{node}', [BoardController::class, 'show'])->name('boards.show');
        Route::post('boards/{node}/batches', [BoardController::class, 'commitBatch'])->name('batches.commit');
        Route::get('boards/{node}/outline', [BoardController::class, 'outline'])->name('boards.outline');
        Route::post('boards/{node}/export', [BoardExchangeController::class, 'export'])->name('boards.export');
        Route::get('boards/{node}/comments', [BoardCommentController::class, 'index'])->name('comments.index');
        Route::post('boards/{node}/comments', [BoardCommentController::class, 'store'])->name('comments.store');
        Route::patch('boards/{node}/comments/{comment}', [BoardCommentController::class, 'update'])->name('comments.update');
    });
