<?php

declare(strict_types=1);

use Illuminate\Container\Container;
use Vaulter\Board\Schema\BoardSchema;
use Vaulter\Schema\VaulterMigration;

return new class extends VaulterMigration
{
    public function up(): void
    {
        Container::getInstance()->make(BoardSchema::class)->create('board_projections');
    }

    public function down(): void
    {
        Container::getInstance()->make(BoardSchema::class)->drop('board_projections');
    }
};
