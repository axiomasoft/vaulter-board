<?php

declare(strict_types=1);

namespace Vaulter\Board\Support;

use Illuminate\Support\Str;
use Vaulter\Board\Data\BoardProblem;

final class BoardTemplates
{
    /** @var list<string> */
    public const array NAMES = ['blank', 'flowchart', 'kanban', 'architecture', 'retrospective'];

    /**
     * @return array<string, mixed>
     */
    public static function build(string $template = 'blank', ?string $boardId = null): array
    {
        if (!in_array($template, self::NAMES, true)) {
            throw new BoardProblem('invalid_template', 422, 'Unsupported board template "'.$template.'".');
        }

        $id = $boardId ?? 'brd_'.Str::uuid();

        return match ($template) {
            'flowchart' => self::flowchart($id),
            'kanban' => self::kanban($id),
            'architecture' => self::architecture($id),
            'retrospective' => self::retrospective($id),
            default => self::blank($id),
        };
    }

    /**
     * @return array<string, mixed>
     */
    public static function blank(?string $boardId = null): array
    {
        return [
            'id' => $boardId ?? 'brd_'.Str::uuid(),
            'version' => 0,
            'nodes' => [],
            'edges' => [],
            'groups' => [],
            'appliedCommandIds' => [],
            'source' => ['kind' => 'native'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function flowchart(string $id): array
    {
        return [
            'id' => $id,
            'version' => 0,
            'nodes' => [
                self::node('n_start', 'terminator', 60, 120, 140, 56, 'Start', 0),
                self::node('n_review', 'rectangle', 260, 116, 160, 64, 'Review Request', 1),
                self::node('n_decide', 'diamond', 480, 108, 120, 80, 'Approved?', 2),
                self::node('n_done', 'terminator', 680, 120, 140, 56, 'Complete', 3),
            ],
            'edges' => [
                self::edge('e_1', 'n_start', 'n_review', 'straight', '', 0, 130, 148, 340, 148),
                self::edge('e_2', 'n_review', 'n_decide', 'straight', '', 1, 340, 148, 540, 148),
                self::edge('e_3', 'n_decide', 'n_done', 'straight', 'Yes', 2, 540, 148, 750, 148),
            ],
            'groups' => [],
            'appliedCommandIds' => [],
            'source' => ['kind' => 'native'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function kanban(string $id): array
    {
        return [
            'id' => $id,
            'version' => 0,
            'nodes' => [
                self::node('col_todo', 'swimlane', 40, 40, 240, 420, 'To Do', 0),
                self::node('col_doing', 'swimlane', 310, 40, 240, 420, 'In Progress', 1),
                self::node('col_done', 'swimlane', 580, 40, 240, 420, 'Done', 2),
                self::node('card_1', 'note', 64, 96, 192, 88, 'Define milestones', 3),
                self::node('card_2', 'note', 334, 96, 192, 88, 'Implement API', 4),
            ],
            'edges' => [],
            'groups' => [],
            'appliedCommandIds' => [],
            'source' => ['kind' => 'native'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function architecture(string $id): array
    {
        return [
            'id' => $id,
            'version' => 0,
            'nodes' => [
                self::node('n_client', 'roundedRectangle', 60, 120, 150, 64, 'Web Client', 0),
                self::node('n_api', 'hexagon', 280, 116, 160, 72, 'API Gateway', 1),
                self::node('n_db', 'cylinder', 520, 112, 140, 80, 'PostgreSQL', 2),
                self::node('n_cloud', 'cloud', 510, 240, 160, 76, 'Object Storage', 3),
            ],
            'edges' => [
                self::edge('e_api', 'n_client', 'n_api', 'straight', 'HTTPS', 0, 135, 152, 360, 152),
                self::edge('e_db', 'n_api', 'n_db', 'straight', 'SQL', 1, 360, 152, 590, 152),
                self::edge('e_obj', 'n_api', 'n_cloud', 'elbow', 'CAS', 2, 360, 152, 590, 278),
            ],
            'groups' => [],
            'appliedCommandIds' => [],
            'source' => ['kind' => 'native'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function retrospective(string $id): array
    {
        return [
            'id' => $id,
            'version' => 0,
            'nodes' => [
                self::node('f_well', 'frame', 40, 40, 260, 320, 'Went Well', 0),
                self::node('f_improve', 'frame', 330, 40, 260, 320, 'To Improve', 1),
                self::node('f_actions', 'frame', 620, 40, 260, 320, 'Action Items', 2),
                self::node('note_1', 'note', 64, 96, 210, 84, 'Clean CI checks', 3),
                self::node('note_2', 'note', 644, 96, 210, 84, 'Automate release notes', 4),
            ],
            'edges' => [],
            'groups' => [],
            'appliedCommandIds' => [],
            'source' => ['kind' => 'native'],
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function node(
        string $id,
        string $kind,
        float $x,
        float $y,
        float $width,
        float $height,
        string $text,
        int $layerIndex,
    ): array {
        return [
            'id' => $id,
            'kind' => $kind,
            'geometry' => [
                'x' => $x,
                'y' => $y,
                'width' => $width,
                'height' => $height,
                'rotation' => 0.0,
            ],
            'text' => $text,
            'locked' => false,
            'layerIndex' => $layerIndex,
            'groupId' => null,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private static function edge(
        string $id,
        string $from,
        string $to,
        string $routing,
        string $label,
        int $layerIndex,
        float $x1,
        float $y1,
        float $x2,
        float $y2,
    ): array {
        $edge = [
            'id' => $id,
            'from' => $from,
            'to' => $to,
            'routing' => $routing,
            'locked' => false,
            'layerIndex' => $layerIndex,
            'points' => [
                ['x' => $x1, 'y' => $y1],
                ['x' => $x2, 'y' => $y2],
            ],
        ];
        if ($label !== '') {
            $edge['label'] = $label;
        }

        return $edge;
    }
}
