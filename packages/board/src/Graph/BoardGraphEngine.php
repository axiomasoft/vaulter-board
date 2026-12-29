<?php

declare(strict_types=1);

namespace Vaulter\Board\Graph;

use Illuminate\Support\Str;
use Vaulter\Board\Data\BoardProblem;

final class BoardGraphEngine
{
    /** @var list<string> */
    public const array NODE_KINDS = [
        'rectangle', 'roundedRectangle', 'ellipse', 'diamond', 'terminator',
        'parallelogram', 'document', 'cylinder', 'hexagon', 'triangle',
        'cloud', 'swimlane', 'container', 'note', 'text', 'frame',
        'comment', 'image', 'unknown',
    ];

    /** @var list<string> */
    public const array EDGE_ROUTINGS = ['straight', 'elbow', 'curved'];

    /** @var list<string> */
    public const array LAYER_ORDERS = ['front', 'forward', 'backward', 'back'];

    /** @var list<string> */
    public const array ARROWHEADS = ['none', 'arrow', 'triangle', 'diamond', 'circle'];

    /** @var list<string> */
    public const array ALIGNMENTS = ['left', 'center', 'right', 'top', 'middle', 'bottom'];

    /** @var list<string> */
    public const array DISTRIBUTIONS = ['horizontal', 'vertical'];

    /** @var list<string> */
    public const array DASH_STYLES = ['solid', 'dashed', 'dotted'];

    /** @var list<string> */
    private const array FORBIDDEN_META_KEYS = ['__proto__', 'constructor', 'prototype'];

    private const string ID_PATTERN = '/^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/D';

    private const string SAFE_COLOR_PATTERN = '/^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent|none)$/D';

    /**
     * @param  array<string, mixed> $raw
     * @return array<string, mixed>
     */
    public function validateAndNormalize(array $raw): array
    {
        $limits = $this->limits();
        $boardId = $this->assertId($raw['id'] ?? null, 'boardId');
        $version = $raw['version'] ?? null;
        if (!is_int($version) || $version < 0) {
            throw new BoardProblem('invalid_board', 422, 'Board version must be a non-negative integer.');
        }

        $rawNodes = $raw['nodes'] ?? null;
        $rawEdges = $raw['edges'] ?? null;
        $rawGroups = $raw['groups'] ?? null;
        if (!is_array($rawNodes) || !array_is_list($rawNodes)
            || !is_array($rawEdges) || !array_is_list($rawEdges)
            || !is_array($rawGroups) || !array_is_list($rawGroups)) {
            throw new BoardProblem('invalid_board', 422, 'Board nodes, edges, and groups must be lists.');
        }

        if (count($rawNodes) > $limits['max_nodes']) {
            throw new BoardProblem('limit_exceeded', 422, 'Node count exceeds limit '.$limits['max_nodes'].'.');
        }
        if (count($rawEdges) > $limits['max_edges']) {
            throw new BoardProblem('limit_exceeded', 422, 'Edge count exceeds limit '.$limits['max_edges'].'.');
        }
        if (count($rawGroups) > $limits['max_groups']) {
            throw new BoardProblem('limit_exceeded', 422, 'Group count exceeds limit '.$limits['max_groups'].'.');
        }

        /** @var array<string, true> $allIds */
        $allIds = [$boardId => true];
        $registerId = static function (string $id, string $kind) use (&$allIds): void {
            if (isset($allIds[$id])) {
                throw new BoardProblem('duplicate_id', 422, 'Duplicate '.$kind.' id "'.$id.'".');
            }
            $allIds[$id] = true;
        };

        /** @var list<array<string, mixed>> $nodes */
        $nodes = [];
        /** @var array<string, array<string, mixed>> $nodesById */
        $nodesById = [];
        foreach ($rawNodes as $rawNode) {
            if (!is_array($rawNode)) {
                throw new BoardProblem('invalid_board', 422, 'Each node must be an object.');
            }
            $node = $this->normalizeNode($rawNode, $limits);
            /** @var string $nid */
            $nid = $node['id'];
            $registerId($nid, 'node');
            $nodes[] = $node;
            $nodesById[$nid] = $node;
        }

        /** @var list<array<string, mixed>> $groups */
        $groups = [];
        /** @var array<string, array<string, mixed>> $groupsById */
        $groupsById = [];
        foreach ($rawGroups as $rawGroup) {
            if (!is_array($rawGroup)) {
                throw new BoardProblem('invalid_board', 422, 'Each group must be an object.');
            }
            $group = $this->normalizeGroup($rawGroup, $limits);
            /** @var string $gid */
            $gid = $group['id'];
            $registerId($gid, 'group');
            $groups[] = $group;
            $groupsById[$gid] = $group;
        }

        /** @var list<array<string, mixed>> $edges */
        $edges = [];
        foreach ($rawEdges as $rawEdge) {
            if (!is_array($rawEdge)) {
                throw new BoardProblem('invalid_board', 422, 'Each edge must be an object.');
            }
            $edge = $this->normalizeEdge($rawEdge, $nodesById, $groupsById, $limits);
            /** @var string $eid */
            $eid = $edge['id'];
            $registerId($eid, 'edge');
            $edges[] = $edge;
        }

        $this->validateGroupHierarchy($nodesById, $groupsById, $limits['max_group_depth']);

        /** @var list<string> $appliedIds */
        $appliedIds = [];
        $rawApplied = $raw['appliedCommandIds'] ?? [];
        if (is_array($rawApplied) && array_is_list($rawApplied)) {
            foreach ($rawApplied as $cid) {
                if (is_string($cid) && $cid !== '' && strlen($cid) <= 256) {
                    $appliedIds[] = $cid;
                }
            }
        }
        if (count($appliedIds) > $limits['max_applied_command_ids']) {
            $appliedIds = array_slice($appliedIds, -$limits['max_applied_command_ids']);
        }

        $result = [
            'id' => $boardId,
            'version' => $version,
            'nodes' => $nodes,
            'edges' => $edges,
            'groups' => $groups,
            'appliedCommandIds' => $appliedIds,
        ];

        if (isset($raw['source']) && is_array($raw['source'])) {
            $result['source'] = $this->normalizeSource($raw['source']);
        }

        return $result;
    }

    /**
     * Atomically apply a validated list of operations to a board, returning the updated board.
     *
     * @param  array<string, mixed>       $board
     * @param  list<array<string, mixed>> $ops
     * @return array<string, mixed>
     */
    public function applyBatch(array $board, string $batchId, array $ops): array
    {
        $limits = $this->limits();
        if ($ops === []) {
            throw new BoardProblem('empty_batch', 422, 'Command batch must contain at least one operation.');
        }
        if (count($ops) > $limits['max_batch_ops']) {
            throw new BoardProblem('batch_limit', 422, 'Batch size exceeds limit '.$limits['max_batch_ops'].'.');
        }

        $working = $this->validateAndNormalize($board);
        foreach ($ops as $index => $op) {
            $working = $this->applySingleOp($working, $op, $index, $limits);
        }

        /** @var int $currentVersion */
        $currentVersion = $working['version'];
        $working['version'] = $currentVersion + 1;

        /** @var list<string> $applied */
        $applied = $working['appliedCommandIds'];
        $applied[] = $batchId;
        if (count($applied) > $limits['max_applied_command_ids']) {
            $applied = array_slice($applied, -$limits['max_applied_command_ids']);
        }
        $working['appliedCommandIds'] = $applied;

        return $this->validateAndNormalize($working);
    }

    /**
     * Compute AI/search-ready structured outline and projection metrics.
     *
     * @param array<string, mixed> $board
     * @return array{
     *     node_count: int,
     *     edge_count: int,
     *     group_count: int,
     *     frame_count: int,
     *     search_text: string,
     *     outline: array<string, mixed>
     * }
     */
    public function summarize(array $board): array
    {
        /** @var list<array<string, mixed>> $nodes */
        $nodes = is_array($board['nodes'] ?? null) ? $board['nodes'] : [];
        /** @var list<array<string, mixed>> $edges */
        $edges = is_array($board['edges'] ?? null) ? $board['edges'] : [];
        /** @var list<array<string, mixed>> $groups */
        $groups = is_array($board['groups'] ?? null) ? $board['groups'] : [];

        $frames = [];
        $outlineNodes = [];
        $searchParts = [];

        foreach ($nodes as $node) {
            $id = $this->strVal($node['id'] ?? '');
            $kind = $this->strVal($node['kind'] ?? 'rectangle');
            $text = $this->strVal($node['text'] ?? '');
            $groupId = is_string($node['groupId'] ?? null) ? $node['groupId'] : null;
            $locked = ($node['locked'] ?? false) === true;

            if ($text !== '') {
                $searchParts[] = $text;
            }
            if ($kind === 'frame' || $kind === 'swimlane') {
                $frames[] = ['id' => $id, 'title' => $text, 'kind' => $kind];
            }
            $outlineNodes[] = [
                'id' => $id,
                'kind' => $kind,
                'text' => $text,
                'groupId' => $groupId,
                'locked' => $locked,
            ];
        }

        $outlineGroups = [];
        foreach ($groups as $group) {
            $name = $this->strVal($group['name'] ?? '');
            if ($name !== '') {
                $searchParts[] = $name;
            }
            $members = is_array($group['memberIds'] ?? null) ? $group['memberIds'] : [];
            $outlineGroups[] = [
                'id' => $this->strVal($group['id'] ?? ''),
                'name' => $name,
                'parentGroupId' => is_string($group['parentGroupId'] ?? null) ? $group['parentGroupId'] : null,
                'memberCount' => count($members),
            ];
        }

        $connections = [];
        foreach ($edges as $edge) {
            $label = is_string($edge['label'] ?? null) ? $edge['label'] : null;
            if ($label !== null && $label !== '') {
                $searchParts[] = $label;
            }
            $entry = [
                'id' => $this->strVal($edge['id'] ?? ''),
                'from' => $this->strVal($edge['from'] ?? ''),
                'to' => $this->strVal($edge['to'] ?? ''),
                'routing' => $this->strVal($edge['routing'] ?? 'straight'),
            ];
            if ($label !== null) {
                $entry['label'] = $label;
            }
            $connections[] = $entry;
        }

        $outline = [
            'boardId' => $this->strVal($board['id'] ?? ''),
            'version' => is_int($board['version'] ?? null) ? $board['version'] : 0,
            'counts' => [
                'nodes' => count($nodes),
                'edges' => count($edges),
                'groups' => count($groups),
                'frames' => count($frames),
            ],
            'frames' => $frames,
            'groups' => $outlineGroups,
            'nodes' => $outlineNodes,
            'connections' => $connections,
        ];

        $searchText = mb_substr(implode("\n", $searchParts), 0, 100_000);

        return [
            'node_count' => count($nodes),
            'edge_count' => count($edges),
            'group_count' => count($groups),
            'frame_count' => count($frames),
            'search_text' => $searchText,
            'outline' => $outline,
        ];
    }

    /**
     * @param  array<string, mixed>                                                                                                                                                        $board
     * @param  array<string, mixed>                                                                                                                                                        $op
     * @param  array{max_nodes: int, max_edges: int, max_groups: int, max_group_depth: int, max_batch_ops: int, max_text_length: int, max_label_length: int, max_applied_command_ids: int} $limits
     * @return array<string, mixed>
     */
    private function applySingleOp(array $board, array $op, int $index, array $limits): array
    {
        $opName = $op['op'] ?? null;
        if (!is_string($opName)) {
            throw new BoardProblem('invalid_op', 422, 'Operation #'.$index.' is missing op name.');
        }

        return match ($opName) {
            'addNode' => $this->opAddNode($board, $op, $limits),
            'updateNode' => $this->opUpdateNode($board, $op, $limits),
            'resizeNode' => $this->opResizeNode($board, $op),
            'rotateNode' => $this->opRotateNode($board, $op),
            'move' => $this->opMove($board, $op),
            'alignNodes' => $this->opAlignNodes($board, $op),
            'distributeNodes' => $this->opDistributeNodes($board, $op),
            'connect' => $this->opConnect($board, $op, $limits),
            'updateEdge' => $this->opUpdateEdge($board, $op, $limits),
            'disconnect' => $this->opDisconnect($board, $op),
            'delete' => $this->opDelete($board, $op),
            'group' => $this->opGroup($board, $op, $limits),
            'ungroup' => $this->opUngroup($board, $op),
            'lock' => $this->opSetLocked($board, $op, true),
            'unlock' => $this->opSetLocked($board, $op, false),
            'reorder' => $this->opReorder($board, $op),
            default => throw new BoardProblem('invalid_op', 422, 'Unsupported operation "'.$opName.'".'),
        };
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function opAddNode(array $board, array $op, array $limits): array
    {
        $id = isset($op['id']) ? $this->assertId($op['id'], 'nodeId') : 'node_'.Str::uuid();
        $kind = $this->assertEnum($op['kind'] ?? null, self::NODE_KINDS, 'kind');
        $geometry = $this->normalizeGeometry($op['geometry'] ?? null, $id);
        $groupId = isset($op['groupId']) ? $this->assertId($op['groupId'], 'groupId') : null;

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        /** @var list<array<string, mixed>> $groups */
        $groups = $board['groups'];

        if ($groupId !== null) {
            $found = false;
            foreach ($groups as $g) {
                if ($g['id'] === $groupId) {
                    $found = true;
                    break;
                }
            }
            if (!$found) {
                throw new BoardProblem('missing_reference', 422, 'Group "'.$groupId.'" does not exist.');
            }
            $this->assertNotLocked($board, [], [$groupId], []);
        }

        $maxLayer = -1;
        foreach ($nodes as $n) {
            $li = is_int($n['layerIndex']) || is_float($n['layerIndex']) ? (int) $n['layerIndex'] : 0;
            if ($li > $maxLayer) {
                $maxLayer = $li;
            }
        }

        $node = [
            'id' => $id,
            'kind' => $kind,
            'geometry' => $geometry,
            'text' => is_string($op['text'] ?? null) ? $op['text'] : '',
            'locked' => ($op['locked'] ?? false) === true,
            'layerIndex' => isset($op['layerIndex']) ? $this->assertFiniteNumber($op['layerIndex'], 'layerIndex') : $maxLayer + 1,
            'groupId' => $groupId,
        ];
        if (isset($op['style']) && is_array($op['style'])) {
            $node['style'] = $this->normalizeNodeStyle($op['style'], $id);
        }
        if (isset($op['meta']) && is_array($op['meta'])) {
            $node['meta'] = $this->normalizeMeta($op['meta'], $id);
        }
        $node = $this->normalizeNode($node, $limits);
        $nodes[] = $node;

        if ($groupId !== null) {
            foreach ($groups as $idx => $g) {
                if ($g['id'] === $groupId) {
                    /** @var list<string> $members */
                    $members = $g['memberIds'];
                    $members[] = $id;
                    $groups[$idx]['memberIds'] = $members;
                }
            }
        }

        $board['nodes'] = $nodes;
        $board['groups'] = $groups;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function opUpdateNode(array $board, array $op, array $limits): array
    {
        $id = $this->assertId($op['id'] ?? null, 'nodeId');
        $this->assertNodeExists($board, $id);
        $this->assertNotLocked($board, [$id], [], []);

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            if ($node['id'] !== $id) {
                continue;
            }
            if (array_key_exists('text', $op)) {
                if (!is_string($op['text'])) {
                    throw new BoardProblem('invalid_op', 422, 'Node text must be a string.');
                }
                $node['text'] = $op['text'];
            }
            if (array_key_exists('kind', $op)) {
                $node['kind'] = $this->assertEnum($op['kind'], self::NODE_KINDS, 'kind');
            }
            if (array_key_exists('style', $op)) {
                if ($op['style'] === null) {
                    unset($node['style']);
                } elseif (is_array($op['style'])) {
                    $existing = is_array($node['style'] ?? null) ? $node['style'] : [];
                    $node['style'] = $this->normalizeNodeStyle(array_merge($existing, $op['style']), $id);
                } else {
                    throw new BoardProblem('invalid_style', 422, 'Node style must be an object or null.');
                }
            }
            if (array_key_exists('meta', $op)) {
                if ($op['meta'] === null) {
                    unset($node['meta']);
                } elseif (is_array($op['meta'])) {
                    $existing = is_array($node['meta'] ?? null) ? $node['meta'] : [];
                    $node['meta'] = $this->normalizeMeta(array_merge($existing, $op['meta']), $id);
                } else {
                    throw new BoardProblem('invalid_meta', 422, 'Node meta must be an object or null.');
                }
            }
            $nodes[$idx] = $this->normalizeNode($node, $limits);
            break;
        }
        $board['nodes'] = $nodes;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opResizeNode(array $board, array $op): array
    {
        $id = $this->assertId($op['id'] ?? null, 'nodeId');
        $width = $this->assertFiniteNumber($op['width'] ?? null, 'width');
        $height = $this->assertFiniteNumber($op['height'] ?? null, 'height');
        if ($width < 0.0 || $height < 0.0) {
            throw new BoardProblem('invalid_geometry', 422, 'Resize width and height must be non-negative.');
        }
        $this->assertNodeExists($board, $id);
        $this->assertNotLocked($board, [$id], [], []);

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            if ($node['id'] !== $id) {
                continue;
            }
            /** @var array<string, float> $geom */
            $geom = $node['geometry'];
            $geom['width'] = $width;
            $geom['height'] = $height;
            if (array_key_exists('x', $op) && $op['x'] !== null) {
                $geom['x'] = $this->assertFiniteNumber($op['x'], 'x');
            }
            if (array_key_exists('y', $op) && $op['y'] !== null) {
                $geom['y'] = $this->assertFiniteNumber($op['y'], 'y');
            }
            $nodes[$idx]['geometry'] = $geom;
            break;
        }
        $board['nodes'] = $nodes;
        $board['edges'] = $this->recomputeEdgesForMoved($board, [$id => true]);

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opRotateNode(array $board, array $op): array
    {
        $id = $this->assertId($op['id'] ?? null, 'nodeId');
        $rotation = $this->assertFiniteNumber($op['rotation'] ?? null, 'rotation');
        $this->assertNodeExists($board, $id);
        $this->assertNotLocked($board, [$id], [], []);

        $normalized = fmod(fmod($rotation, 360.0) + 360.0, 360.0);
        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            if ($node['id'] === $id) {
                /** @var array<string, float> $geom */
                $geom = $node['geometry'];
                $geom['rotation'] = $normalized;
                $nodes[$idx]['geometry'] = $geom;
                break;
            }
        }
        $board['nodes'] = $nodes;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opMove(array $board, array $op): array
    {
        $dx = $this->assertFiniteNumber($op['dx'] ?? null, 'dx');
        $dy = $this->assertFiniteNumber($op['dy'] ?? null, 'dy');
        $ids = $this->assertIdList($op['ids'] ?? null, 'ids');
        ['nodes' => $nodeIds, 'groups' => $groupIds, 'edges' => $edgeIds] = $this->expandTargets($board, $ids);
        if ($edgeIds !== [] && $nodeIds === [] && $groupIds === []) {
            throw new BoardProblem('invalid_op', 422, 'Attached edges follow their nodes and cannot be moved directly.');
        }
        $this->assertNotLocked($board, array_keys($nodeIds), array_keys($groupIds), []);

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            /** @var string $nid */
            $nid = $node['id'];
            if (!isset($nodeIds[$nid])) {
                continue;
            }
            /** @var array<string, float> $geom */
            $geom = $node['geometry'];
            $geom['x'] += $dx;
            $geom['y'] += $dy;
            $nodes[$idx]['geometry'] = $geom;
        }
        $board['nodes'] = $nodes;
        $board['edges'] = $this->recomputeEdgesForMoved($board, $nodeIds);

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opAlignNodes(array $board, array $op): array
    {
        $alignment = $this->assertEnum($op['alignment'] ?? null, self::ALIGNMENTS, 'alignment');
        $ids = array_values(array_unique($this->assertIdList($op['ids'] ?? null, 'ids')));
        if (count($ids) < 2) {
            throw new BoardProblem('invalid_op', 422, 'alignNodes requires at least two distinct node ids.');
        }

        /** @var array<string, array<string, mixed>> $nodesById */
        $nodesById = $this->indexById($board['nodes']);
        $targets = [];
        $movedSet = [];
        foreach ($ids as $id) {
            if (!isset($nodesById[$id])) {
                throw new BoardProblem('missing_reference', 422, 'Node "'.$id.'" does not exist.');
            }
            $targets[] = $nodesById[$id];
            $movedSet[$id] = true;
        }
        $this->assertNotLocked($board, $ids, [], []);

        $xs = array_map(fn (array $n): float => $this->geomFloat($n, 'x'), $targets);
        $rightXs = array_map(fn (array $n): float => $this->geomFloat($n, 'x') + $this->geomFloat($n, 'width'), $targets);
        $ys = array_map(fn (array $n): float => $this->geomFloat($n, 'y'), $targets);
        $bottomYs = array_map(fn (array $n): float => $this->geomFloat($n, 'y') + $this->geomFloat($n, 'height'), $targets);

        $minX = min($xs);
        $maxX = max($rightXs);
        $centerX = ($minX + $maxX) / 2.0;
        $minY = min($ys);
        $maxY = max($bottomYs);
        $middleY = ($minY + $maxY) / 2.0;

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            /** @var string $nid */
            $nid = $node['id'];
            if (!isset($movedSet[$nid])) {
                continue;
            }
            /** @var array<string, float> $geom */
            $geom = $node['geometry'];
            match ($alignment) {
                'left' => $geom['x'] = $minX,
                'center' => $geom['x'] = $centerX - ($geom['width'] / 2.0),
                'right' => $geom['x'] = $maxX - $geom['width'],
                'top' => $geom['y'] = $minY,
                'middle' => $geom['y'] = $middleY - ($geom['height'] / 2.0),
                'bottom' => $geom['y'] = $maxY - $geom['height'],
                default => null,
            };
            $nodes[$idx]['geometry'] = $geom;
        }

        $board['nodes'] = $nodes;
        $board['edges'] = $this->recomputeEdgesForMoved($board, $movedSet);

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opDistributeNodes(array $board, array $op): array
    {
        $axis = $this->assertEnum($op['axis'] ?? null, self::DISTRIBUTIONS, 'axis');
        $ids = array_values(array_unique($this->assertIdList($op['ids'] ?? null, 'ids')));
        if (count($ids) < 3) {
            throw new BoardProblem('invalid_op', 422, 'distributeNodes requires at least three distinct node ids.');
        }

        /** @var array<string, array<string, mixed>> $nodesById */
        $nodesById = $this->indexById($board['nodes']);
        $targets = [];
        $movedSet = [];
        foreach ($ids as $id) {
            if (!isset($nodesById[$id])) {
                throw new BoardProblem('missing_reference', 422, 'Node "'.$id.'" does not exist.');
            }
            $targets[] = $nodesById[$id];
            $movedSet[$id] = true;
        }
        $this->assertNotLocked($board, $ids, [], []);

        $coordKey = $axis === 'horizontal' ? 'x' : 'y';
        $sizeKey = $axis === 'horizontal' ? 'width' : 'height';
        usort($targets, fn (array $a, array $b): int => $this->geomFloat($a, $coordKey) <=> $this->geomFloat($b, $coordKey));

        $first = $targets[0];
        $last = $targets[count($targets) - 1];
        $totalSpan = ($this->geomFloat($last, $coordKey) + $this->geomFloat($last, $sizeKey)) - $this->geomFloat($first, $coordKey);
        $totalSizes = 0.0;
        foreach ($targets as $t) {
            $totalSizes += $this->geomFloat($t, $sizeKey);
        }
        $gap = ($totalSpan - $totalSizes) / (float) (count($targets) - 1);

        /** @var array<string, float> $positions */
        $positions = [];
        $cursor = $this->geomFloat($first, $coordKey);
        foreach ($targets as $t) {
            $tid = $this->strVal($t['id'] ?? '');
            $positions[$tid] = $cursor;
            $cursor += $this->geomFloat($t, $sizeKey) + $gap;
        }

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            /** @var string $nid */
            $nid = $node['id'];
            if (isset($positions[$nid])) {
                /** @var array<string, float> $geom */
                $geom = $node['geometry'];
                $geom[$coordKey] = $positions[$nid];
                $nodes[$idx]['geometry'] = $geom;
            }
        }

        $board['nodes'] = $nodes;
        $board['edges'] = $this->recomputeEdgesForMoved($board, $movedSet);

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function opConnect(array $board, array $op, array $limits): array
    {
        $id = isset($op['id']) ? $this->assertId($op['id'], 'edgeId') : 'edge_'.Str::uuid();
        $from = $this->assertId($op['from'] ?? null, 'from');
        $to = $this->assertId($op['to'] ?? null, 'to');
        $routing = isset($op['routing']) ? $this->assertEnum($op['routing'], self::EDGE_ROUTINGS, 'routing') : 'straight';

        $nodesById = $this->indexById($board['nodes']);
        $groupsById = $this->indexById($board['groups']);
        if (isset($nodesById[$from]) && isset($nodesById[$to])) {
            $this->assertNotLocked($board, [$from, $to], [], []);
        }

        /** @var list<array<string, mixed>> $edges */
        $edges = $board['edges'];
        $maxLayer = -1;
        foreach ($edges as $e) {
            $li = is_int($e['layerIndex']) || is_float($e['layerIndex']) ? (int) $e['layerIndex'] : 0;
            if ($li > $maxLayer) {
                $maxLayer = $li;
            }
        }

        $draft = [
            'id' => $id,
            'from' => $from,
            'to' => $to,
            'routing' => $routing,
            'locked' => ($op['locked'] ?? false) === true,
            'layerIndex' => isset($op['layerIndex']) ? $this->assertFiniteNumber($op['layerIndex'], 'layerIndex') : $maxLayer + 1,
            'points' => [],
        ];
        if (isset($op['label'])) {
            $draft['label'] = $op['label'];
        }
        if (isset($op['startHead'])) {
            $draft['startHead'] = $this->assertEnum($op['startHead'], self::ARROWHEADS, 'startHead');
        }
        if (isset($op['endHead'])) {
            $draft['endHead'] = $this->assertEnum($op['endHead'], self::ARROWHEADS, 'endHead');
        }
        if (isset($op['style']) && is_array($op['style'])) {
            $draft['style'] = $this->normalizeEdgeStyle($op['style'], $id);
        }

        $edge = $this->normalizeEdge($draft, $nodesById, $groupsById, $limits);
        $edge['points'] = $this->computeEdgePoints($nodesById[$from], $nodesById[$to], $routing);
        $edges[] = $edge;
        $board['edges'] = $edges;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function opUpdateEdge(array $board, array $op, array $limits): array
    {
        $id = $this->assertId($op['id'] ?? null, 'edgeId');
        $this->assertEdgeExists($board, $id);
        $this->assertNotLocked($board, [], [], [$id]);

        $nodesById = $this->indexById($board['nodes']);
        $groupsById = $this->indexById($board['groups']);
        /** @var list<array<string, mixed>> $edges */
        $edges = $board['edges'];
        foreach ($edges as $idx => $edge) {
            if ($edge['id'] !== $id) {
                continue;
            }
            if (array_key_exists('label', $op)) {
                if ($op['label'] === null) {
                    unset($edge['label']);
                } elseif (is_string($op['label'])) {
                    $edge['label'] = $op['label'];
                } else {
                    throw new BoardProblem('invalid_op', 422, 'Edge label must be a string or null.');
                }
            }
            $routingChanged = false;
            if (array_key_exists('routing', $op)) {
                $edge['routing'] = $this->assertEnum($op['routing'], self::EDGE_ROUTINGS, 'routing');
                $routingChanged = true;
            }
            if (array_key_exists('startHead', $op)) {
                $edge['startHead'] = $this->assertEnum($op['startHead'], self::ARROWHEADS, 'startHead');
            }
            if (array_key_exists('endHead', $op)) {
                $edge['endHead'] = $this->assertEnum($op['endHead'], self::ARROWHEADS, 'endHead');
            }
            if (array_key_exists('style', $op)) {
                if ($op['style'] === null) {
                    unset($edge['style']);
                } elseif (is_array($op['style'])) {
                    $existing = is_array($edge['style'] ?? null) ? $edge['style'] : [];
                    $edge['style'] = $this->normalizeEdgeStyle(array_merge($existing, $op['style']), $id);
                } else {
                    throw new BoardProblem('invalid_style', 422, 'Edge style must be an object or null.');
                }
            }
            $edge = $this->normalizeEdge($edge, $nodesById, $groupsById, $limits);
            if ($routingChanged) {
                /** @var string $fromId */
                $fromId = $edge['from'];
                /** @var string $toId */
                $toId = $edge['to'];
                /** @var string $routing */
                $routing = $edge['routing'];
                $edge['points'] = $this->computeEdgePoints($nodesById[$fromId], $nodesById[$toId], $routing);
            }
            $edges[$idx] = $edge;
            break;
        }
        $board['edges'] = $edges;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opDisconnect(array $board, array $op): array
    {
        $edgeIds = $this->assertIdList($op['edgeIds'] ?? null, 'edgeIds');
        $edgesById = $this->indexById($board['edges']);
        $removeSet = [];
        foreach ($edgeIds as $eid) {
            if (!isset($edgesById[$eid])) {
                throw new BoardProblem('missing_reference', 422, 'Edge "'.$eid.'" does not exist.');
            }
            $removeSet[$eid] = true;
        }
        $this->assertNotLocked($board, [], [], array_keys($removeSet));

        /** @var list<array<string, mixed>> $edges */
        $edges = $board['edges'];
        $board['edges'] = array_values(array_filter(
            $edges,
            fn (array $e): bool => !isset($removeSet[$this->strVal($e['id'] ?? '')]),
        ));

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opDelete(array $board, array $op): array
    {
        $ids = $this->assertIdList($op['ids'] ?? null, 'ids');
        ['nodes' => $nodeIds, 'groups' => $groupIds, 'edges' => $edgeIds] = $this->expandTargets($board, $ids);
        $this->assertNotLocked($board, array_keys($nodeIds), array_keys($groupIds), array_keys($edgeIds));

        /** @var list<array<string, mixed>> $edges */
        $edges = $board['edges'];
        $incidentEdges = $edgeIds;
        foreach ($edges as $edge) {
            /** @var string $from */
            $from = $edge['from'];
            /** @var string $to */
            $to = $edge['to'];
            /** @var string $eid */
            $eid = $edge['id'];
            if (isset($nodeIds[$from]) || isset($nodeIds[$to])) {
                if (($edge['locked'] ?? false) === true) {
                    throw new BoardProblem('locked', 422, 'Incident edge "'.$eid.'" is locked.');
                }
                $incidentEdges[$eid] = true;
            }
        }

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        $nextNodes = [];
        foreach ($nodes as $node) {
            /** @var string $nid */
            $nid = $node['id'];
            if (isset($nodeIds[$nid])) {
                continue;
            }
            if (is_string($node['groupId'] ?? null) && isset($groupIds[$node['groupId']])) {
                $node['groupId'] = null;
            }
            $nextNodes[] = $node;
        }

        /** @var list<array<string, mixed>> $groups */
        $groups = $board['groups'];
        $nextGroups = [];
        foreach ($groups as $group) {
            /** @var string $gid */
            $gid = $group['id'];
            if (isset($groupIds[$gid])) {
                continue;
            }
            /** @var list<string> $members */
            $members = $group['memberIds'];
            $group['memberIds'] = array_values(array_filter(
                $members,
                static fn (string $m): bool => !isset($nodeIds[$m]) && !isset($groupIds[$m]),
            ));
            if (is_string($group['parentGroupId'] ?? null) && isset($groupIds[$group['parentGroupId']])) {
                $group['parentGroupId'] = null;
            }
            $nextGroups[] = $group;
        }

        $board['nodes'] = $nextNodes;
        $board['edges'] = array_values(array_filter(
            $edges,
            fn (array $e): bool => !isset($incidentEdges[$this->strVal($e['id'] ?? '')]),
        ));
        $board['groups'] = $nextGroups;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function opGroup(array $board, array $op, array $limits): array
    {
        $id = isset($op['id']) ? $this->assertId($op['id'], 'groupId') : 'grp_'.Str::uuid();
        $memberIds = $this->assertIdList($op['memberIds'] ?? null, 'memberIds');
        $parentGroupId = isset($op['parentGroupId'])
            ? $this->assertId($op['parentGroupId'], 'parentGroupId')
            : null;

        $memberSet = [];
        foreach ($memberIds as $mid) {
            if ($mid === $id) {
                throw new BoardProblem('group_cycle', 422, 'Group "'.$id.'" cannot contain itself.');
            }
            if (isset($memberSet[$mid])) {
                throw new BoardProblem('duplicate_group_member', 422, 'Group "'.$id.'" lists member "'.$mid.'" twice.');
            }
            $memberSet[$mid] = true;
        }

        $nodesById = $this->indexById($board['nodes']);
        $groupsById = $this->indexById($board['groups']);
        $lockNodes = [];
        $lockGroups = [];
        if ($parentGroupId !== null) {
            if (!isset($groupsById[$parentGroupId])) {
                throw new BoardProblem('missing_reference', 422, 'Parent group "'.$parentGroupId.'" does not exist.');
            }
            $lockGroups[] = $parentGroupId;
        }
        foreach ($memberIds as $mid) {
            if (isset($nodesById[$mid])) {
                $lockNodes[] = $mid;
                if (is_string($nodesById[$mid]['groupId'] ?? null)) {
                    $lockGroups[] = $nodesById[$mid]['groupId'];
                }
            } elseif (isset($groupsById[$mid])) {
                $lockGroups[] = $mid;
                if (is_string($groupsById[$mid]['parentGroupId'] ?? null)) {
                    $lockGroups[] = $groupsById[$mid]['parentGroupId'];
                }
            } else {
                throw new BoardProblem('missing_reference', 422, 'Member "'.$mid.'" does not exist.');
            }
        }
        $this->assertNotLocked($board, $lockNodes, $lockGroups, []);

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            /** @var string $nid */
            $nid = $node['id'];
            if (isset($memberSet[$nid])) {
                $nodes[$idx]['groupId'] = $id;
            }
        }

        /** @var list<array<string, mixed>> $groups */
        $groups = $board['groups'];
        $maxLayer = -1;
        foreach ($groups as $idx => $group) {
            $li = is_int($group['layerIndex']) || is_float($group['layerIndex']) ? (int) $group['layerIndex'] : 0;
            if ($li > $maxLayer) {
                $maxLayer = $li;
            }
            /** @var list<string> $oldMembers */
            $oldMembers = $group['memberIds'];
            $filtered = array_values(array_filter(
                $oldMembers,
                static fn (string $m): bool => !isset($memberSet[$m]),
            ));
            /** @var string $gid */
            $gid = $group['id'];
            if (isset($memberSet[$gid])) {
                $groups[$idx]['parentGroupId'] = $id;
            }
            if ($parentGroupId !== null && $gid === $parentGroupId && !in_array($id, $filtered, true)) {
                $filtered[] = $id;
            }
            $groups[$idx]['memberIds'] = $filtered;
        }

        $newGroup = [
            'id' => $id,
            'memberIds' => $memberIds,
            'parentGroupId' => $parentGroupId,
            'locked' => ($op['locked'] ?? false) === true,
            'layerIndex' => isset($op['layerIndex']) ? $this->assertFiniteNumber($op['layerIndex'], 'layerIndex') : $maxLayer + 1,
        ];
        if (isset($op['name']) && is_string($op['name'])) {
            $newGroup['name'] = $op['name'];
        }
        $groups[] = $this->normalizeGroup($newGroup, $limits);

        $board['nodes'] = $nodes;
        $board['groups'] = $groups;

        return $this->validateAndNormalize($board);
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opUngroup(array $board, array $op): array
    {
        $groupIds = $this->assertIdList($op['groupIds'] ?? null, 'groupIds');
        $groupsById = $this->indexById($board['groups']);
        $dissolve = [];
        foreach ($groupIds as $gid) {
            if (!isset($groupsById[$gid])) {
                throw new BoardProblem('missing_reference', 422, 'Group "'.$gid.'" does not exist.');
            }
            $dissolve[$gid] = true;
        }
        $this->assertNotLocked($board, [], array_keys($dissolve), []);

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            if (is_string($node['groupId'] ?? null) && isset($dissolve[$node['groupId']])) {
                $nodes[$idx]['groupId'] = null;
            }
        }

        /** @var list<array<string, mixed>> $groups */
        $groups = $board['groups'];
        $nextGroups = [];
        foreach ($groups as $group) {
            /** @var string $gid */
            $gid = $group['id'];
            if (isset($dissolve[$gid])) {
                continue;
            }
            /** @var list<string> $members */
            $members = $group['memberIds'];
            $group['memberIds'] = array_values(array_filter(
                $members,
                static fn (string $m): bool => !isset($dissolve[$m]),
            ));
            if (is_string($group['parentGroupId'] ?? null) && isset($dissolve[$group['parentGroupId']])) {
                $group['parentGroupId'] = null;
            }
            $nextGroups[] = $group;
        }

        $board['nodes'] = $nodes;
        $board['groups'] = $nextGroups;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opSetLocked(array $board, array $op, bool $locked): array
    {
        $ids = $this->assertIdList($op['ids'] ?? null, 'ids');
        ['nodes' => $nodeIds, 'groups' => $groupIds, 'edges' => $edgeIds] = $this->expandTargets($board, $ids);

        /** @var list<array<string, mixed>> $nodes */
        $nodes = $board['nodes'];
        foreach ($nodes as $idx => $node) {
            if (isset($nodeIds[$this->strVal($node['id'] ?? '')])) {
                $nodes[$idx]['locked'] = $locked;
            }
        }
        /** @var list<array<string, mixed>> $edges */
        $edges = $board['edges'];
        foreach ($edges as $idx => $edge) {
            if (isset($edgeIds[$this->strVal($edge['id'] ?? '')])) {
                $edges[$idx]['locked'] = $locked;
            }
        }
        /** @var list<array<string, mixed>> $groups */
        $groups = $board['groups'];
        foreach ($groups as $idx => $group) {
            if (isset($groupIds[$this->strVal($group['id'] ?? '')])) {
                $groups[$idx]['locked'] = $locked;
            }
        }

        $board['nodes'] = $nodes;
        $board['edges'] = $edges;
        $board['groups'] = $groups;

        return $board;
    }

    /**
     * @param  array<string, mixed> $board
     * @param  array<string, mixed> $op
     * @return array<string, mixed>
     */
    private function opReorder(array $board, array $op): array
    {
        $ids = $this->assertIdList($op['ids'] ?? null, 'ids');
        $to = $this->assertEnum($op['to'] ?? null, self::LAYER_ORDERS, 'to');

        $nodesById = $this->indexById($board['nodes']);
        $edgesById = $this->indexById($board['edges']);
        $groupsById = $this->indexById($board['groups']);
        $nodeSet = [];
        $edgeSet = [];
        $groupSet = [];

        foreach ($ids as $id) {
            if (isset($nodesById[$id])) {
                $nodeSet[$id] = true;
            } elseif (isset($edgesById[$id])) {
                $edgeSet[$id] = true;
            } elseif (isset($groupsById[$id])) {
                $groupSet[$id] = true;
            } else {
                throw new BoardProblem('missing_reference', 422, 'Object "'.$id.'" does not exist.');
            }
        }

        $this->assertNotLocked($board, array_keys($nodeSet), array_keys($groupSet), array_keys($edgeSet));

        if ($nodeSet !== []) {
            /** @var list<array<string, mixed>> $nodes */
            $nodes = $board['nodes'];
            $board['nodes'] = $this->reorderList($nodes, $nodeSet, $to);
        }
        if ($edgeSet !== []) {
            /** @var list<array<string, mixed>> $edges */
            $edges = $board['edges'];
            $board['edges'] = $this->reorderList($edges, $edgeSet, $to);
        }
        if ($groupSet !== []) {
            /** @var list<array<string, mixed>> $groups */
            $groups = $board['groups'];
            $board['groups'] = $this->reorderList($groups, $groupSet, $to);
        }

        return $board;
    }

    /**
     * @param  list<array<string, mixed>> $items
     * @param  array<string, true>        $targetSet
     * @return list<array<string, mixed>>
     */
    private function reorderList(array $items, array $targetSet, string $to): array
    {
        usort($items, fn (array $a, array $b): int => $this->numFloat($a['layerIndex'] ?? 0) <=> $this->numFloat($b['layerIndex'] ?? 0));
        $picked = [];
        $rest = [];
        foreach ($items as $item) {
            if (isset($targetSet[$this->strVal($item['id'] ?? '')])) {
                $picked[] = $item;
            } else {
                $rest[] = $item;
            }
        }
        if ($picked === [] || $rest === []) {
            return $items;
        }

        if ($to === 'front') {
            $next = array_merge($rest, $picked);
        } elseif ($to === 'back') {
            $next = array_merge($picked, $rest);
        } else {
            $next = $items;
            $step = $to === 'forward' ? 1 : -1;
            $count = count($next);
            $indices = $step > 0 ? range($count - 1, 0, -1) : range(0, $count - 1);
            foreach ($indices as $idx) {
                $swap = $idx + $step;
                if ($swap < 0 || $swap >= $count) {
                    continue;
                }
                if (!isset($targetSet[$this->strVal($next[$idx]['id'] ?? '')]) || isset($targetSet[$this->strVal($next[$swap]['id'] ?? '')])) {
                    continue;
                }
                $tmp = $next[$idx];
                $next[$idx] = $next[$swap];
                $next[$swap] = $tmp;
            }
        }

        foreach ($next as $idx => $item) {
            $next[$idx]['layerIndex'] = $idx;
        }

        return $next;
    }

    /**
     * @param  array<string, mixed>                                                                       $board
     * @param  list<string>                                                                               $rawIds
     * @return array{nodes: array<string, true>, groups: array<string, true>, edges: array<string, true>}
     */
    private function expandTargets(array $board, array $rawIds): array
    {
        $nodesById = $this->indexById($board['nodes']);
        $groupsById = $this->indexById($board['groups']);
        $edgesById = $this->indexById($board['edges']);

        $nodeIds = [];
        $groupIds = [];
        $edgeIds = [];

        foreach ($rawIds as $id) {
            if (isset($nodesById[$id])) {
                $nodeIds[$id] = true;
            } elseif (isset($groupsById[$id])) {
                ['groups' => $gids, 'nodes' => $nids] = $this->expandGroup($board, $id);
                foreach ($gids as $gid => $_) {
                    $groupIds[$gid] = true;
                }
                foreach ($nids as $nid => $_) {
                    $nodeIds[$nid] = true;
                }
            } elseif (isset($edgesById[$id])) {
                $edgeIds[$id] = true;
            } else {
                throw new BoardProblem('missing_reference', 422, 'Object "'.$id.'" does not exist.');
            }
        }

        return ['nodes' => $nodeIds, 'groups' => $groupIds, 'edges' => $edgeIds];
    }

    /**
     * Linear O(N + G) group expansion using pre-indexed adjacency maps.
     *
     * @param  array<string, mixed>                                           $board
     * @return array{groups: array<string, true>, nodes: array<string, true>}
     */
    private function expandGroup(array $board, string $rootGroupId): array
    {
        $groupsById = $this->indexById($board['groups']);
        $nodesById = $this->indexById($board['nodes']);
        /** @var array<string, list<string>> $nodesByGroup */
        $nodesByGroup = [];
        foreach ($nodesById as $nid => $node) {
            if (is_string($node['groupId'] ?? null)) {
                $nodesByGroup[$node['groupId']][] = $nid;
            }
        }
        /** @var array<string, list<string>> $childGroups */
        $childGroups = [];
        foreach ($groupsById as $gid => $group) {
            if (is_string($group['parentGroupId'] ?? null)) {
                $childGroups[$group['parentGroupId']][] = $gid;
            }
        }

        $visitedGroups = [];
        $visitingGroups = [];
        $memberNodes = [];

        $walk = static function (string $gid) use (&$walk, &$visitedGroups, &$visitingGroups, &$memberNodes, $groupsById, $nodesById, $nodesByGroup, $childGroups): void {
            if (isset($visitingGroups[$gid])) {
                throw new BoardProblem('group_cycle', 422, 'Cycle encountered while expanding group "'.$gid.'".');
            }
            if (isset($visitedGroups[$gid])) {
                return;
            }
            $visitingGroups[$gid] = true;
            $group = $groupsById[$gid] ?? null;
            if ($group !== null) {
                /** @var list<string> $members */
                $members = $group['memberIds'];
                foreach ($members as $mid) {
                    if (isset($nodesById[$mid])) {
                        $memberNodes[$mid] = true;
                    } elseif (isset($groupsById[$mid])) {
                        $walk($mid);
                    }
                }
                foreach ($nodesByGroup[$gid] ?? [] as $nid) {
                    $memberNodes[$nid] = true;
                }
                foreach ($childGroups[$gid] ?? [] as $childId) {
                    $walk($childId);
                }
            }
            unset($visitingGroups[$gid]);
            $visitedGroups[$gid] = true;
        };

        $walk($rootGroupId);

        return ['groups' => $visitedGroups, 'nodes' => $memberNodes];
    }

    /**
     * @param array<string, mixed> $board
     * @param list<string>         $nodeIds
     * @param list<string>         $groupIds
     * @param list<string>         $edgeIds
     */
    private function assertNotLocked(array $board, array $nodeIds, array $groupIds, array $edgeIds): void
    {
        $nodesById = $this->indexById($board['nodes']);
        $groupsById = $this->indexById($board['groups']);
        $edgesById = $this->indexById($board['edges']);

        $ancestorLocked = static function (?string $gid) use ($groupsById): bool {
            $seen = [];
            $cur = $gid;
            while ($cur !== null) {
                if (isset($seen[$cur])) {
                    break;
                }
                $seen[$cur] = true;
                $group = $groupsById[$cur] ?? null;
                if ($group === null) {
                    break;
                }
                if (($group['locked'] ?? false) === true) {
                    return true;
                }
                $cur = is_string($group['parentGroupId'] ?? null) ? $group['parentGroupId'] : null;
            }

            return false;
        };

        foreach ($groupIds as $gid) {
            $group = $groupsById[$gid] ?? null;
            if ($group === null) {
                continue;
            }
            $parentId = is_string($group['parentGroupId'] ?? null) ? $group['parentGroupId'] : null;
            if (($group['locked'] ?? false) === true || $ancestorLocked($parentId)) {
                throw new BoardProblem('locked', 422, 'Group "'.$gid.'" is locked.');
            }
        }
        foreach ($nodeIds as $nid) {
            $node = $nodesById[$nid] ?? null;
            if ($node === null) {
                continue;
            }
            $gid = is_string($node['groupId'] ?? null) ? $node['groupId'] : null;
            if (($node['locked'] ?? false) === true || $ancestorLocked($gid)) {
                throw new BoardProblem('locked', 422, 'Node "'.$nid.'" is locked.');
            }
        }
        foreach ($edgeIds as $eid) {
            $edge = $edgesById[$eid] ?? null;
            if ($edge !== null && ($edge['locked'] ?? false) === true) {
                throw new BoardProblem('locked', 422, 'Edge "'.$eid.'" is locked.');
            }
        }
    }

    /**
     * @param  array<string, mixed>       $board
     * @param  array<string, true>        $movedNodeIds
     * @return list<array<string, mixed>>
     */
    private function recomputeEdgesForMoved(array $board, array $movedNodeIds): array
    {
        $nodesById = $this->indexById($board['nodes']);
        /** @var list<array<string, mixed>> $edges */
        $edges = $board['edges'];
        foreach ($edges as $idx => $edge) {
            /** @var string $from */
            $from = $edge['from'];
            /** @var string $to */
            $to = $edge['to'];
            if (!isset($movedNodeIds[$from]) && !isset($movedNodeIds[$to])) {
                continue;
            }
            if (isset($nodesById[$from], $nodesById[$to])) {
                /** @var string $routing */
                $routing = $edge['routing'];
                $edges[$idx]['points'] = $this->computeEdgePoints($nodesById[$from], $nodesById[$to], $routing);
            }
        }

        return $edges;
    }

    /**
     * @param  array<string, mixed>            $fromNode
     * @param  array<string, mixed>            $toNode
     * @return list<array{x: float, y: float}>
     */
    private function computeEdgePoints(array $fromNode, array $toNode, string $routing): array
    {
        /** @var array<string, float> $fg */
        $fg = $fromNode['geometry'];
        /** @var array<string, float> $tg */
        $tg = $toNode['geometry'];
        $start = ['x' => $fg['x'] + ($fg['width'] / 2.0), 'y' => $fg['y'] + ($fg['height'] / 2.0)];
        $end = ['x' => $tg['x'] + ($tg['width'] / 2.0), 'y' => $tg['y'] + ($tg['height'] / 2.0)];

        if ($routing === 'elbow') {
            $midX = ($start['x'] + $end['x']) / 2.0;

            return [$start, ['x' => $midX, 'y' => $start['y']], ['x' => $midX, 'y' => $end['y']], $end];
        }
        if ($routing === 'curved') {
            $dx = $end['x'] - $start['x'];
            $dy = $end['y'] - $start['y'];

            return [
                $start,
                ['x' => (($start['x'] + $end['x']) / 2.0) - ($dy * 0.12), 'y' => (($start['y'] + $end['y']) / 2.0) + ($dx * 0.12)],
                $end,
            ];
        }

        return [$start, $end];
    }

    /**
     * @param array<string, array<string, mixed>> $nodesById
     * @param array<string, array<string, mixed>> $groupsById
     */
    private function validateGroupHierarchy(array $nodesById, array $groupsById, int $maxDepth): void
    {
        /** @var array<string, array<string, true>> $childGroups */
        $childGroups = [];
        /** @var array<string, string> $ownerGroupOfNode */
        $ownerGroupOfNode = [];
        /** @var array<string, string> $ownerGroupOfGroup */
        $ownerGroupOfGroup = [];
        /** @var array<string, string> $listedChildGroup */
        $listedChildGroup = [];

        foreach ($groupsById as $gid => $group) {
            $parentId = is_string($group['parentGroupId'] ?? null) ? $group['parentGroupId'] : null;
            if ($parentId !== null) {
                if (!isset($groupsById[$parentId])) {
                    throw new BoardProblem('missing_reference', 422, 'Group "'.$gid.'" references missing parent "'.$parentId.'".');
                }
                if ($parentId === $gid) {
                    throw new BoardProblem('group_cycle', 422, 'Group "'.$gid.'" cannot contain itself.');
                }
                if (isset($ownerGroupOfGroup[$gid]) && $ownerGroupOfGroup[$gid] !== $parentId) {
                    throw new BoardProblem('conflicting_group_parent', 422, 'Group "'.$gid.'" has conflicting parents.');
                }
                $ownerGroupOfGroup[$gid] = $parentId;
                $childGroups[$parentId][$gid] = true;
            }

            $seen = [];
            /** @var list<string> $members */
            $members = $group['memberIds'];
            foreach ($members as $mid) {
                if (isset($seen[$mid])) {
                    throw new BoardProblem('duplicate_group_member', 422, 'Group "'.$gid.'" lists member "'.$mid.'" twice.');
                }
                $seen[$mid] = true;
                if ($mid === $gid) {
                    throw new BoardProblem('group_cycle', 422, 'Group "'.$gid.'" cannot contain itself.');
                }
                if (isset($nodesById[$mid])) {
                    if (isset($ownerGroupOfNode[$mid]) && $ownerGroupOfNode[$mid] !== $gid) {
                        throw new BoardProblem('conflicting_group_parent', 422, 'Node "'.$mid.'" belongs to multiple groups.');
                    }
                    $ownerGroupOfNode[$mid] = $gid;
                } elseif (isset($groupsById[$mid])) {
                    if (isset($ownerGroupOfGroup[$mid]) && $ownerGroupOfGroup[$mid] !== $gid) {
                        throw new BoardProblem('conflicting_group_parent', 422, 'Group "'.$mid.'" has conflicting parents.');
                    }
                    $ownerGroupOfGroup[$mid] = $gid;
                    $listedChildGroup[$mid] = $gid;
                    $childGroups[$gid][$mid] = true;
                } else {
                    throw new BoardProblem('missing_reference', 422, 'Group "'.$gid.'" references missing member "'.$mid.'".');
                }
            }
        }

        /** @var array<string, int> $color */
        $color = [];
        /** @var array<string, int> $depthMemo */
        $depthMemo = [];
        $dfs = static function (string $gid) use (&$dfs, &$color, &$depthMemo, $childGroups, $maxDepth): int {
            $state = $color[$gid] ?? 0;
            if ($state === 1) {
                throw new BoardProblem('group_cycle', 422, 'Cyclic group hierarchy detected at "'.$gid.'".');
            }
            if ($state === 2) {
                return $depthMemo[$gid] ?? 1;
            }
            $color[$gid] = 1;
            $maxChild = 0;
            foreach (array_keys($childGroups[$gid] ?? []) as $childId) {
                $maxChild = max($maxChild, $dfs($childId));
            }
            $color[$gid] = 2;
            $depth = 1 + $maxChild;
            if ($depth > $maxDepth) {
                throw new BoardProblem('group_depth_limit', 422, 'Group nesting depth exceeds limit '.$maxDepth.'.');
            }

            return $depthMemo[$gid] = $depth;
        };
        foreach (array_keys($groupsById) as $gid) {
            $dfs($gid);
        }

        // Bidirectional membership invariant
        foreach ($nodesById as $nid => $node) {
            $nodeGroup = is_string($node['groupId'] ?? null) ? $node['groupId'] : null;
            if ($nodeGroup !== null && !isset($groupsById[$nodeGroup])) {
                throw new BoardProblem('missing_reference', 422, 'Node "'.$nid.'" references missing group "'.$nodeGroup.'".');
            }
            $owner = $ownerGroupOfNode[$nid] ?? null;
            if ($nodeGroup !== $owner) {
                throw new BoardProblem('inconsistent_group_membership', 422, 'Node "'.$nid.'" groupId does not match group memberIds.');
            }
        }
        foreach ($groupsById as $gid => $group) {
            $parentId = is_string($group['parentGroupId'] ?? null) ? $group['parentGroupId'] : null;
            $listedParent = $listedChildGroup[$gid] ?? null;
            if ($parentId !== $listedParent) {
                throw new BoardProblem('inconsistent_group_membership', 422, 'Group "'.$gid.'" parentGroupId does not match parent memberIds.');
            }
        }
    }

    /**
     * @param  array<mixed, mixed>  $raw
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function normalizeNode(array $raw, array $limits): array
    {
        $id = $this->assertId($raw['id'] ?? null, 'nodeId');
        $kind = $this->assertEnum($raw['kind'] ?? null, self::NODE_KINDS, 'kind');
        $geometry = $this->normalizeGeometry($raw['geometry'] ?? null, $id);
        $text = $raw['text'] ?? '';
        if (!is_string($text) || strlen($text) > $limits['max_text_length']) {
            throw new BoardProblem('limit_exceeded', 422, 'Node "'.$id.'" text exceeds limit.');
        }
        $locked = $raw['locked'] ?? false;
        if (!is_bool($locked)) {
            throw new BoardProblem('invalid_board', 422, 'Node "'.$id.'" locked flag must be boolean.');
        }
        $layerIndex = $this->assertFiniteNumber($raw['layerIndex'] ?? 0, 'layerIndex');
        $groupId = null;
        if (array_key_exists('groupId', $raw) && $raw['groupId'] !== null) {
            $groupId = $this->assertId($raw['groupId'], 'groupId');
        }

        $node = [
            'id' => $id,
            'kind' => $kind,
            'geometry' => $geometry,
            'text' => $text,
            'locked' => $locked,
            'layerIndex' => $layerIndex,
            'groupId' => $groupId,
        ];
        if (isset($raw['style']) && is_array($raw['style'])) {
            $node['style'] = $this->normalizeNodeStyle($raw['style'], $id);
        }
        if (isset($raw['meta']) && is_array($raw['meta'])) {
            $node['meta'] = $this->normalizeMeta($raw['meta'], $id);
        }

        return $node;
    }

    /**
     * @param  array<mixed, mixed>                 $raw
     * @param  array<string, array<string, mixed>> $nodesById
     * @param  array<string, array<string, mixed>> $groupsById
     * @param  array<string, int>                  $limits
     * @return array<string, mixed>
     */
    private function normalizeEdge(array $raw, array $nodesById, array $groupsById, array $limits): array
    {
        $id = $this->assertId($raw['id'] ?? null, 'edgeId');
        $from = $this->assertId($raw['from'] ?? null, 'from');
        $to = $this->assertId($raw['to'] ?? null, 'to');
        if ($from === $to) {
            throw new BoardProblem('self_loop', 422, 'Edge "'.$id.'" cannot connect node to itself.');
        }
        if (!isset($nodesById[$from])) {
            $code = isset($groupsById[$from]) ? 'invalid_endpoint' : 'dangling_edge';
            throw new BoardProblem($code, 422, 'Edge "'.$id.'" references invalid source "'.$from.'".');
        }
        if (!isset($nodesById[$to])) {
            $code = isset($groupsById[$to]) ? 'invalid_endpoint' : 'dangling_edge';
            throw new BoardProblem($code, 422, 'Edge "'.$id.'" references invalid target "'.$to.'".');
        }

        $routing = $this->assertEnum($raw['routing'] ?? 'straight', self::EDGE_ROUTINGS, 'routing');
        $locked = $raw['locked'] ?? false;
        if (!is_bool($locked)) {
            throw new BoardProblem('invalid_board', 422, 'Edge "'.$id.'" locked flag must be boolean.');
        }
        $layerIndex = $this->assertFiniteNumber($raw['layerIndex'] ?? 0, 'layerIndex');

        $rawPoints = $raw['points'] ?? [];
        if (!is_array($rawPoints) || !array_is_list($rawPoints)) {
            throw new BoardProblem('invalid_geometry', 422, 'Edge "'.$id.'" points must be a list.');
        }
        $points = [];
        foreach ($rawPoints as $pt) {
            if (!is_array($pt)) {
                throw new BoardProblem('invalid_geometry', 422, 'Edge "'.$id.'" point must be an object.');
            }
            $points[] = [
                'x' => $this->assertFiniteNumber($pt['x'] ?? null, 'point.x'),
                'y' => $this->assertFiniteNumber($pt['y'] ?? null, 'point.y'),
            ];
        }

        $edge = [
            'id' => $id,
            'from' => $from,
            'to' => $to,
            'routing' => $routing,
            'locked' => $locked,
            'layerIndex' => $layerIndex,
            'points' => $points,
        ];
        if (array_key_exists('label', $raw) && $raw['label'] !== null) {
            if (!is_string($raw['label']) || strlen($raw['label']) > $limits['max_label_length']) {
                throw new BoardProblem('limit_exceeded', 422, 'Edge "'.$id.'" label exceeds limit.');
            }
            $edge['label'] = $raw['label'];
        }
        if (isset($raw['startHead'])) {
            $edge['startHead'] = $this->assertEnum($raw['startHead'], self::ARROWHEADS, 'startHead');
        }
        if (isset($raw['endHead'])) {
            $edge['endHead'] = $this->assertEnum($raw['endHead'], self::ARROWHEADS, 'endHead');
        }
        if (isset($raw['style']) && is_array($raw['style'])) {
            $edge['style'] = $this->normalizeEdgeStyle($raw['style'], $id);
        }

        return $edge;
    }

    /**
     * @param  array<mixed, mixed>  $raw
     * @param  array<string, int>   $limits
     * @return array<string, mixed>
     */
    private function normalizeGroup(array $raw, array $limits): array
    {
        $id = $this->assertId($raw['id'] ?? null, 'groupId');
        $rawMembers = $raw['memberIds'] ?? [];
        if (!is_array($rawMembers) || !array_is_list($rawMembers)) {
            throw new BoardProblem('invalid_board', 422, 'Group "'.$id.'" memberIds must be a list.');
        }
        $memberIds = [];
        foreach ($rawMembers as $mid) {
            $memberIds[] = $this->assertId($mid, 'memberId');
        }
        $parentGroupId = null;
        if (array_key_exists('parentGroupId', $raw) && $raw['parentGroupId'] !== null) {
            $parentGroupId = $this->assertId($raw['parentGroupId'], 'parentGroupId');
        }
        $locked = $raw['locked'] ?? false;
        if (!is_bool($locked)) {
            throw new BoardProblem('invalid_board', 422, 'Group "'.$id.'" locked flag must be boolean.');
        }
        $layerIndex = $this->assertFiniteNumber($raw['layerIndex'] ?? 0, 'layerIndex');

        $group = [
            'id' => $id,
            'memberIds' => $memberIds,
            'parentGroupId' => $parentGroupId,
            'locked' => $locked,
            'layerIndex' => $layerIndex,
        ];
        if (array_key_exists('name', $raw) && $raw['name'] !== null) {
            if (!is_string($raw['name']) || strlen($raw['name']) > $limits['max_label_length']) {
                throw new BoardProblem('limit_exceeded', 422, 'Group "'.$id.'" name exceeds limit.');
            }
            $group['name'] = $raw['name'];
        }

        return $group;
    }

    /**
     * @return array{x: float, y: float, width: float, height: float, rotation: float}
     */
    private function normalizeGeometry(mixed $raw, string $nodeId): array
    {
        if (!is_array($raw)) {
            throw new BoardProblem('invalid_geometry', 422, 'Node "'.$nodeId.'" geometry must be an object.');
        }
        $x = $this->assertFiniteNumber($raw['x'] ?? null, 'geometry.x');
        $y = $this->assertFiniteNumber($raw['y'] ?? null, 'geometry.y');
        $width = $this->assertFiniteNumber($raw['width'] ?? null, 'geometry.width');
        $height = $this->assertFiniteNumber($raw['height'] ?? null, 'geometry.height');
        $rotation = $this->assertFiniteNumber($raw['rotation'] ?? 0.0, 'geometry.rotation');
        if ($width < 0.0 || $height < 0.0) {
            throw new BoardProblem('invalid_geometry', 422, 'Node "'.$nodeId.'" width and height must be non-negative.');
        }

        return ['x' => $x, 'y' => $y, 'width' => $width, 'height' => $height, 'rotation' => $rotation];
    }

    /**
     * @param  array<mixed, mixed>  $raw
     * @return array<string, mixed>
     */
    private function normalizeNodeStyle(array $raw, string $nodeId): array
    {
        $out = [];
        foreach (['fill', 'stroke', 'textColor'] as $colorField) {
            if (array_key_exists($colorField, $raw) && $raw[$colorField] !== null) {
                $val = $raw[$colorField];
                if (!is_string($val) || preg_match(self::SAFE_COLOR_PATTERN, $val) !== 1) {
                    throw new BoardProblem('invalid_style', 422, 'Node "'.$nodeId.'" has unsafe '.$colorField.' color.');
                }
                $out[$colorField] = $val;
            }
        }
        if (array_key_exists('strokeWidth', $raw) && $raw['strokeWidth'] !== null) {
            $sw = $this->assertFiniteNumber($raw['strokeWidth'], 'strokeWidth');
            if ($sw < 0.0 || $sw > 64.0) {
                throw new BoardProblem('invalid_style', 422, 'Node "'.$nodeId.'" strokeWidth out of bounds.');
            }
            $out['strokeWidth'] = $sw;
        }
        if (array_key_exists('fontSize', $raw) && $raw['fontSize'] !== null) {
            $fs = $this->assertFiniteNumber($raw['fontSize'], 'fontSize');
            if ($fs < 4.0 || $fs > 256.0) {
                throw new BoardProblem('invalid_style', 422, 'Node "'.$nodeId.'" fontSize out of bounds.');
            }
            $out['fontSize'] = $fs;
        }
        if (array_key_exists('opacity', $raw) && $raw['opacity'] !== null) {
            $op = $this->assertFiniteNumber($raw['opacity'], 'opacity');
            if ($op < 0.0 || $op > 1.0) {
                throw new BoardProblem('invalid_style', 422, 'Node "'.$nodeId.'" opacity out of bounds.');
            }
            $out['opacity'] = $op;
        }
        if (array_key_exists('dash', $raw) && $raw['dash'] !== null) {
            $out['dash'] = $this->assertEnum($raw['dash'], self::DASH_STYLES, 'dash');
        }

        return $out;
    }

    /**
     * @param  array<mixed, mixed>  $raw
     * @return array<string, mixed>
     */
    private function normalizeEdgeStyle(array $raw, string $edgeId): array
    {
        $out = [];
        if (array_key_exists('stroke', $raw) && $raw['stroke'] !== null) {
            $val = $raw['stroke'];
            if (!is_string($val) || preg_match(self::SAFE_COLOR_PATTERN, $val) !== 1) {
                throw new BoardProblem('invalid_style', 422, 'Edge "'.$edgeId.'" has unsafe stroke color.');
            }
            $out['stroke'] = $val;
        }
        if (array_key_exists('strokeWidth', $raw) && $raw['strokeWidth'] !== null) {
            $sw = $this->assertFiniteNumber($raw['strokeWidth'], 'strokeWidth');
            if ($sw < 0.0 || $sw > 64.0) {
                throw new BoardProblem('invalid_style', 422, 'Edge "'.$edgeId.'" strokeWidth out of bounds.');
            }
            $out['strokeWidth'] = $sw;
        }
        if (array_key_exists('dash', $raw) && $raw['dash'] !== null) {
            $out['dash'] = $this->assertEnum($raw['dash'], self::DASH_STYLES, 'dash');
        }

        return $out;
    }

    /**
     * @param  array<mixed, mixed>                       $raw
     * @return array<string, string|int|float|bool|null>
     */
    private function normalizeMeta(array $raw, string $nodeId): array
    {
        if (count($raw) > 64) {
            throw new BoardProblem('limit_exceeded', 422, 'Node "'.$nodeId.'" meta exceeds 64 keys.');
        }
        $out = [];
        foreach ($raw as $key => $val) {
            $k = (string) $key;
            if ($k === '' || strlen($k) > 128 || in_array($k, self::FORBIDDEN_META_KEYS, true)) {
                throw new BoardProblem('invalid_meta', 422, 'Node "'.$nodeId.'" has invalid meta key.');
            }
            if ($val === null || is_bool($val) || is_int($val)) {
                $out[$k] = $val;
            } elseif (is_float($val)) {
                if (!is_finite($val)) {
                    throw new BoardProblem('invalid_meta', 422, 'Node "'.$nodeId.'" meta float must be finite.');
                }
                $out[$k] = $val;
            } elseif (is_string($val)) {
                if (strlen($val) > 4096) {
                    throw new BoardProblem('limit_exceeded', 422, 'Node "'.$nodeId.'" meta string exceeds limit.');
                }
                $out[$k] = $val;
            } else {
                throw new BoardProblem('invalid_meta', 422, 'Node "'.$nodeId.'" meta values must be scalar or null.');
            }
        }

        return $out;
    }

    /**
     * @param  array<mixed, mixed>  $raw
     * @return array<string, mixed>
     */
    private function normalizeSource(array $raw): array
    {
        $kind = $this->assertEnum($raw['kind'] ?? 'native', ['native', 'vsdx-import', 'mermaid-import'], 'source.kind');
        $out = ['kind' => $kind];
        if (isset($raw['originalByteLength']) && is_int($raw['originalByteLength']) && $raw['originalByteLength'] >= 0) {
            $out['originalByteLength'] = $raw['originalByteLength'];
        }
        if (isset($raw['originalSha256']) && is_string($raw['originalSha256']) && preg_match('/^[0-9a-f]{64}$/D', $raw['originalSha256']) === 1) {
            $out['originalSha256'] = $raw['originalSha256'];
        }
        if (isset($raw['pageCount']) && is_int($raw['pageCount']) && $raw['pageCount'] >= 0) {
            $out['pageCount'] = $raw['pageCount'];
        }
        if (isset($raw['readOnlyOriginal']) && is_bool($raw['readOnlyOriginal'])) {
            $out['readOnlyOriginal'] = $raw['readOnlyOriginal'];
        }

        return $out;
    }

    private function assertId(mixed $value, string $label): string
    {
        if (!is_string($value) || preg_match(self::ID_PATTERN, $value) !== 1) {
            throw new BoardProblem('invalid_id', 422, 'Invalid opaque '.$label.'.');
        }

        return $value;
    }

    /**
     * @return list<string>
     */
    private function assertIdList(mixed $value, string $label): array
    {
        if (!is_array($value) || !array_is_list($value) || $value === []) {
            throw new BoardProblem('invalid_op', 422, $label.' must be a non-empty list of ids.');
        }
        $out = [];
        foreach ($value as $item) {
            $out[] = $this->assertId($item, $label);
        }

        return $out;
    }

    /**
     * @param list<string> $allowed
     */
    private function assertEnum(mixed $value, array $allowed, string $label): string
    {
        if (!is_string($value) || !in_array($value, $allowed, true)) {
            throw new BoardProblem('invalid_enum', 422, 'Invalid value for '.$label.'.');
        }

        return $value;
    }

    private function assertFiniteNumber(mixed $value, string $label): float
    {
        if (!is_int($value) && !is_float($value)) {
            throw new BoardProblem('invalid_geometry', 422, $label.' must be a finite number.');
        }
        $num = (float) $value;
        if (!is_finite($num)) {
            throw new BoardProblem('invalid_geometry', 422, $label.' must be a finite number.');
        }

        return $num;
    }

    /**
     * @param array<string, mixed> $board
     */
    private function assertNodeExists(array $board, string $id): void
    {
        $nodesById = $this->indexById($board['nodes']);
        if (!isset($nodesById[$id])) {
            throw new BoardProblem('missing_reference', 422, 'Node "'.$id.'" does not exist.');
        }
    }

    /**
     * @param array<string, mixed> $board
     */
    private function assertEdgeExists(array $board, string $id): void
    {
        $edgesById = $this->indexById($board['edges']);
        if (!isset($edgesById[$id])) {
            throw new BoardProblem('missing_reference', 422, 'Edge "'.$id.'" does not exist.');
        }
    }

    /**
     * @return array<string, array<string, mixed>>
     */
    private function indexById(mixed $items): array
    {
        if (!is_array($items)) {
            return [];
        }
        $map = [];
        foreach ($items as $item) {
            if (is_array($item) && is_string($item['id'] ?? null)) {
                /** @var array<string, mixed> $typed */
                $typed = $item;
                $map[$item['id']] = $typed;
            }
        }

        return $map;
    }

    /**
     * @param array<string, mixed> $node
     */
    private function geomFloat(array $node, string $key): float
    {
        $geom = $node['geometry'] ?? null;
        if (!is_array($geom)) {
            return 0.0;
        }

        return $this->numFloat($geom[$key] ?? 0.0);
    }

    private function numFloat(mixed $value): float
    {
        return is_int($value) || is_float($value) ? (float) $value : 0.0;
    }

    private function strVal(mixed $value): string
    {
        return is_string($value) ? $value : '';
    }

    /**
     * @return array{max_nodes: int, max_edges: int, max_groups: int, max_group_depth: int, max_batch_ops: int, max_text_length: int, max_label_length: int, max_applied_command_ids: int}
     */
    private function limits(): array
    {
        $hasConfig = function_exists('app') && app()->bound('config');
        $intCfg = static function (string $key, int $default) use ($hasConfig): int {
            $val = $hasConfig ? config('vaulter-board.limits.'.$key, $default) : $default;

            return is_int($val) && $val > 0 ? $val : $default;
        };

        return [
            'max_nodes' => $intCfg('max_nodes', 5_000),
            'max_edges' => $intCfg('max_edges', 10_000),
            'max_groups' => $intCfg('max_groups', 1_000),
            'max_group_depth' => $intCfg('max_group_depth', 32),
            'max_batch_ops' => $intCfg('max_batch_ops', 200),
            'max_text_length' => $intCfg('max_text_length', 20_000),
            'max_label_length' => $intCfg('max_label_length', 2_000),
            'max_applied_command_ids' => $intCfg('max_applied_command_ids', 1_000),
        ];
    }
}
