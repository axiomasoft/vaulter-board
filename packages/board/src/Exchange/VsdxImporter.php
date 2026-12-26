<?php

declare(strict_types=1);

namespace Vaulter\Board\Exchange;

use DOMDocument;
use DOMElement;
use Illuminate\Support\Str;
use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Graph\BoardGraphEngine;

final readonly class VsdxImporter
{
    private const float PX_PER_INCH = 96.0;

    private const float MAX_MAGNITUDE = 100_000.0;

    public const int MAX_PAGES = 200;

    public const int MAX_SHAPES_PER_PAGE = 5_000;

    public const int MAX_TOTAL_SHAPES = 20_000;

    public const int MAX_DEPTH = 32;

    /** @var list<array{0: string, 1: string}> */
    private const array NAME_KINDS = [
        ['/swimlane|functional band/i', 'swimlane'],
        ['/frame/i', 'frame'],
        ['/container/i', 'container'],
        ['/sticky|note/i', 'note'],
        ['/comment|callout/i', 'comment'],
        ['/decision|diamond/i', 'diamond'],
        ['/terminator|start\/end|start-end/i', 'terminator'],
        ['/database|data ?store|cylinder|direct data/i', 'cylinder'],
        ['/^data$|parallelogram|input\/output/i', 'parallelogram'],
        ['/document/i', 'document'],
        ['/hexagon|preparation/i', 'hexagon'],
        ['/triangle/i', 'triangle'],
        ['/cloud/i', 'cloud'],
        ['/rounded/i', 'roundedRectangle'],
        ['/ellipse|circle|oval/i', 'ellipse'],
        ['/process|rectangle|square|\bbox\b/i', 'rectangle'],
    ];

    public function __construct(
        private VsdxArchiveGuard $guard,
        private BoardGraphEngine $engine,
    ) {}

    /**
     * Parse raw VSDX bytes into a validated native Board array and structured loss report.
     *
     * @return array{
     *     board: array<string, mixed>,
     *     losses: list<array<string, mixed>>,
     *     sha256: string,
     *     page_count: int
     * }
     */
    public function import(string $bytes, ?string $boardId = null, int $maxTotalShapes = self::MAX_TOTAL_SHAPES): array
    {
        $sha256 = hash('sha256', $bytes);
        $parts = $this->guard->inspectAndRead($bytes);

        $rootRels = $this->readRels($parts, '');
        $docTarget = null;
        foreach ($rootRels as $rel) {
            if (str_contains($rel['type'], 'schemas.microsoft.com/visio/') && str_ends_with($rel['type'], '/relationships/document')) {
                $docTarget = $rel['target'];
                break;
            }
        }
        if ($docTarget === null) {
            throw new BoardProblem('not_vsdx', 422, 'Archive is a ZIP file but not a Visio .vsdx drawing.');
        }
        if (!isset($parts[$docTarget])) {
            throw new BoardProblem('missing_part', 422, 'Missing VSDX document part.');
        }

        $docRels = $this->readRels($parts, $docTarget);
        $pagesTarget = null;
        $mastersTarget = null;
        foreach ($docRels as $rel) {
            if (str_ends_with($rel['type'], '/relationships/pages')) {
                $pagesTarget = $rel['target'];
            } elseif (str_ends_with($rel['type'], '/relationships/masters')) {
                $mastersTarget = $rel['target'];
            }
        }
        if ($pagesTarget === null || !isset($parts[$pagesTarget])) {
            throw new BoardProblem('missing_part', 422, 'The Visio drawing has no pages part.');
        }

        /** @var list<array<string, mixed>> $losses */
        $losses = [];
        /** @var array<string, string> $masterNames */
        $masterNames = [];
        if ($mastersTarget !== null && isset($parts[$mastersTarget])) {
            $mastersDom = $this->loadDom($parts[$mastersTarget]);
            if ($mastersDom !== null && $mastersDom->documentElement instanceof DOMElement) {
                foreach ($this->directChildElements($mastersDom->documentElement, 'Master') as $masterEl) {
                    $mid = $masterEl->getAttribute('ID');
                    if ($mid !== '') {
                        $name = $masterEl->getAttribute('NameU');
                        $masterNames[$mid] = $name !== '' ? $name : $masterEl->getAttribute('Name');
                    }
                }
            }
        }

        $pagesDom = $this->loadDom($parts[$pagesTarget]);
        if ($pagesDom === null || !$pagesDom->documentElement instanceof DOMElement) {
            throw new BoardProblem('unsafe_archive', 422, 'Unable to parse VSDX pages part.');
        }

        $pageRels = $this->readRels($parts, $pagesTarget);
        /** @var array<string, string> $pageRelMap */
        $pageRelMap = [];
        foreach ($pageRels as $rel) {
            $pageRelMap[$rel['id']] = $rel['target'];
        }

        $listedPages = $this->directChildElements($pagesDom->documentElement, 'Page');
        if (count($listedPages) > self::MAX_PAGES) {
            $losses[] = [
                'code' => 'pages-truncated',
                'page' => '*',
                'pageId' => '*',
                'message' => 'Only the first '.self::MAX_PAGES.' pages were imported.',
            ];
            $listedPages = array_slice($listedPages, 0, self::MAX_PAGES);
        }

        /** @var list<array<string, mixed>> $nodes */
        $nodes = [];
        /** @var list<array<string, mixed>> $edges */
        $edges = [];
        /** @var list<array<string, mixed>> $groups */
        $groups = [];
        $pageOffsetY = 0.0;
        $totalShapes = 0;
        $importedPages = 0;

        foreach ($listedPages as $pageIdx => $pageEl) {
            $pageId = $pageEl->getAttribute('ID');
            if ($pageId === '') {
                $pageId = (string) ($pageIdx + 1);
            }
            $pageName = $pageEl->getAttribute('Name');
            if ($pageName === '') {
                $pageName = $pageEl->getAttribute('NameU');
            }
            if ($pageName === '') {
                $pageName = 'Page-'.($pageIdx + 1);
            }

            $relEl = $this->firstDirectChild($pageEl, 'Rel');
            $relId = $relEl !== null ? $this->attributeByLocalName($relEl, 'id') : '';
            $partPath = $pageRelMap[$relId] ?? null;
            $pageDom = $partPath !== null && isset($parts[$partPath]) ? $this->loadDom($parts[$partPath]) : null;
            if ($pageDom === null || !$pageDom->documentElement instanceof DOMElement) {
                $losses[] = [
                    'code' => 'page-unreadable',
                    'page' => $pageName,
                    'pageId' => $pageId,
                    'message' => 'Page "'.$pageName.'" could not be read.',
                ];

                continue;
            }
            $importedPages++;

            $pageSheet = $this->cellsOf($this->firstDirectChild($pageEl, 'PageSheet'));
            $rawPageScale = $this->num($pageSheet['PageScale'] ?? null, 1.0);
            $rawDrawingScale = $this->num($pageSheet['DrawingScale'] ?? null, 1.0);
            $ratio = ($rawPageScale > 0.0 ? $rawPageScale : 1.0) / ($rawDrawingScale > 0.0 ? $rawDrawingScale : 1.0);
            $scale = self::PX_PER_INCH * max(1e-4, min(1e4, $ratio));
            $heightIn = $this->num($pageSheet['PageHeight'] ?? null, 11.0);
            $safeHeightIn = $heightIn > 0.0 ? $heightIn : 11.0;

            $glue = $this->readGlue($pageDom->documentElement);
            /** @var array<string, true> $seenIds */
            $seenIds = [];
            /** @var list<array{id: string, name: string, masterName: ?string, kind: string, x: float, y: float, width: float, height: float, rotation: float, text: string, parentId: ?string}> $pageShapes */
            $pageShapes = [];
            /** @var list<array{id: string, name: string, begin: array{x: float, y: float}, end: array{x: float, y: float}, beginShapeId: ?string, endShapeId: ?string, text: string}> $pageConnectors */
            $pageConnectors = [];
            $pageCount = 0;
            $truncated = false;

            $walkShapes = function (
                ?DOMElement $parentEl,
                float $offsetX,
                float $offsetY,
                ?string $parentShapeId,
                int $depth,
            ) use (
                &$walkShapes,
                &$pageCount,
                &$totalShapes,
                &$truncated,
                &$seenIds,
                &$pageShapes,
                &$pageConnectors,
                &$losses,
                $maxTotalShapes,
                $pageName,
                $pageId,
                $masterNames,
                $safeHeightIn,
                $scale,
                $glue,
            ): void {
                if ($parentEl === null) {
                    return;
                }
                foreach ($this->directChildElements($parentEl, 'Shape') as $shapeEl) {
                    if ($shapeEl->getAttribute('Type') === 'Guide') {
                        continue;
                    }
                    if ($pageCount >= self::MAX_SHAPES_PER_PAGE || $totalShapes >= $maxTotalShapes) {
                        if (!$truncated) {
                            $truncated = true;
                            $losses[] = [
                                'code' => 'shapes-truncated',
                                'page' => $pageName,
                                'pageId' => $pageId,
                                'message' => 'Shape budget reached while reading page "'.$pageName.'".',
                            ];
                        }

                        return;
                    }
                    $pageCount++;
                    $totalShapes++;

                    $rawId = $shapeEl->getAttribute('ID');
                    if ($rawId === '') {
                        $rawId = 'shape-'.$pageCount;
                    }
                    $shapeId = $rawId;
                    if (isset($seenIds[$shapeId])) {
                        $n = 2;
                        while (isset($seenIds[$rawId.'~'.$n])) {
                            $n++;
                        }
                        $shapeId = $rawId.'~'.$n;
                        $losses[] = [
                            'code' => 'duplicate-shape-id',
                            'page' => $pageName,
                            'pageId' => $pageId,
                            'shapeId' => $rawId,
                            'message' => 'Duplicate shape id "'.$rawId.'" renamed to "'.$shapeId.'".',
                        ];
                    }
                    $seenIds[$shapeId] = true;

                    $cells = $this->cellsOf($shapeEl);
                    $masterAttr = $shapeEl->getAttribute('Master');
                    $masterName = $masterAttr !== '' ? ($masterNames[$masterAttr] ?? null) : null;
                    $shapeName = $shapeEl->getAttribute('NameU');
                    if ($shapeName === '') {
                        $shapeName = $shapeEl->getAttribute('Name');
                    }
                    $textEl = $this->firstDirectChild($shapeEl, 'Text');
                    $text = $textEl !== null ? $this->cleanText($textEl->textContent) : '';
                    if (strlen($text) > 20_000) {
                        $text = substr($text, 0, 20_000);
                        $losses[] = [
                            'code' => 'text-truncated',
                            'page' => $pageName,
                            'pageId' => $pageId,
                            'shapeId' => $shapeId,
                            'message' => 'Text truncated to 20000 bytes.',
                        ];
                    }

                    if (isset($cells['BeginX'], $cells['EndX'])) {
                        $glued = $glue[$rawId] ?? [];
                        $pageConnectors[] = [
                            'id' => $shapeId,
                            'name' => $shapeName,
                            'begin' => [
                                'x' => round(($offsetX + $this->num($cells['BeginX'], 0.0)) * $scale, 3),
                                'y' => round(($safeHeightIn - ($offsetY + $this->num($cells['BeginY'] ?? null, 0.0))) * $scale, 3),
                            ],
                            'end' => [
                                'x' => round(($offsetX + $this->num($cells['EndX'], 0.0)) * $scale, 3),
                                'y' => round(($safeHeightIn - ($offsetY + $this->num($cells['EndY'] ?? null, 0.0))) * $scale, 3),
                            ],
                            'beginShapeId' => $glued['begin'] ?? null,
                            'endShapeId' => $glued['end'] ?? null,
                            'text' => $text,
                        ];

                        continue;
                    }

                    $wIn = abs($this->num($cells['Width'] ?? null, 1.0));
                    $hIn = abs($this->num($cells['Height'] ?? null, 1.0));
                    $pinX = $offsetX + $this->num($cells['PinX'] ?? null, $wIn / 2.0);
                    $pinY = $offsetY + $this->num($cells['PinY'] ?? null, $hIn / 2.0);
                    $angleRad = $this->num($cells['Angle'] ?? null, 0.0);
                    $rotation = round(fmod(fmod((-$angleRad * 180.0) / M_PI, 360.0) + 360.0, 360.0), 3);
                    $x = round(($pinX - ($wIn / 2.0)) * $scale, 3);
                    $y = round(($safeHeightIn - ($pinY + ($hIn / 2.0))) * $scale, 3);
                    $width = round($wIn * $scale, 3);
                    $height = round($hIn * $scale, 3);
                    $kind = $this->classifyKind($shapeEl, $masterName, $cells, $text);

                    if ($kind === 'unknown') {
                        $losses[] = [
                            'code' => 'unknown-shape',
                            'page' => $pageName,
                            'pageId' => $pageId,
                            'shapeId' => $shapeId,
                            'shapeName' => $shapeName,
                            'masterName' => $masterName,
                            'message' => 'Unknown shape "'.($shapeName !== '' ? $shapeName : $shapeId).'" imported as placeholder.',
                        ];
                    } elseif ($kind === 'image') {
                        $losses[] = [
                            'code' => 'unsupported-foreign-data',
                            'page' => $pageName,
                            'pageId' => $pageId,
                            'shapeId' => $shapeId,
                            'shapeName' => $shapeName,
                            'masterName' => $masterName,
                            'message' => 'Foreign/image shape imported without embedded payload.',
                        ];
                    }

                    $pageShapes[] = [
                        'id' => $shapeId,
                        'name' => $shapeName,
                        'masterName' => $masterName,
                        'kind' => $kind,
                        'x' => $x,
                        'y' => $y,
                        'width' => $width,
                        'height' => $height,
                        'rotation' => $rotation,
                        'text' => $text,
                        'parentId' => $parentShapeId,
                    ];

                    $nested = $this->firstDirectChild($shapeEl, 'Shapes');
                    if ($nested !== null) {
                        if ($depth >= self::MAX_DEPTH) {
                            $losses[] = [
                                'code' => 'depth-truncated',
                                'page' => $pageName,
                                'pageId' => $pageId,
                                'shapeId' => $shapeId,
                                'message' => 'Nested group exceeded depth limit '.self::MAX_DEPTH.'.',
                            ];
                        } else {
                            $locPinX = $this->num($cells['LocPinX'] ?? null, $wIn / 2.0);
                            $locPinY = $this->num($cells['LocPinY'] ?? null, $hIn / 2.0);
                            $walkShapes($nested, $pinX - $locPinX, $pinY - $locPinY, $shapeId, $depth + 1);
                        }
                    }
                }
            };

            $walkShapes($this->firstDirectChild($pageDom->documentElement, 'Shapes'), 0.0, 0.0, null, 0);

            // Preserve nested Visio parentId grouping hierarchy with bidirectional invariants.
            /** @var array<string, array{id: string, name: string, masterName: ?string, kind: string, x: float, y: float, width: float, height: float, rotation: float, text: string, parentId: ?string}> $shapeById */
            $shapeById = [];
            /** @var array<string, true> $parentShapeIds */
            $parentShapeIds = [];
            foreach ($pageShapes as $sh) {
                $sid = $sh['id'];
                $shapeById[$sid] = $sh;
                if ($sh['parentId'] !== null) {
                    $parentShapeIds[$sh['parentId']] = true;
                }
            }

            /** @var array<string, string> $groupIdByParent */
            $groupIdByParent = [];
            /** @var array<string, list<string>> $groupMembers */
            $groupMembers = [];
            foreach (array_keys($parentShapeIds) as $pid) {
                $gid = 'vsdx_grp_'.Str::uuid();
                $groupIdByParent[$pid] = $gid;
                $groupMembers[$gid] = [];
            }

            /** @var array<string, string> $nodeIdByShapeId */
            $nodeIdByShapeId = [];
            /** @var array<string, array<string, mixed>> $pageNodesById */
            $pageNodesById = [];
            foreach ($pageShapes as $sh) {
                $nodeId = 'vsdx_node_'.Str::uuid();
                $sid = $sh['id'];
                $nodeIdByShapeId[$sid] = $nodeId;

                $assignedGroup = null;
                if ($sh['parentId'] !== null && isset($groupIdByParent[$sh['parentId']])) {
                    $assignedGroup = $groupIdByParent[$sh['parentId']];
                } elseif (isset($groupIdByParent[$sid])) {
                    $assignedGroup = $groupIdByParent[$sid];
                }
                if ($assignedGroup !== null) {
                    $groupMembers[$assignedGroup][] = $nodeId;
                }

                $node = [
                    'id' => $nodeId,
                    'kind' => $sh['kind'],
                    'geometry' => [
                        'x' => $sh['x'],
                        'y' => round($sh['y'] + $pageOffsetY, 3),
                        'width' => $sh['width'],
                        'height' => $sh['height'],
                        'rotation' => $sh['rotation'],
                    ],
                    'text' => $sh['text'],
                    'locked' => false,
                    'layerIndex' => count($nodes),
                    'groupId' => $assignedGroup,
                    'meta' => [
                        'vsdxPageId' => $pageId,
                        'vsdxPageName' => $pageName,
                        'vsdxShapeId' => $sid,
                        'vsdxShapeName' => $sh['name'],
                        'vsdxMasterName' => $sh['masterName'],
                        'lossPlaceholder' => $sh['kind'] === 'unknown' || $sh['kind'] === 'image',
                    ],
                ];
                $nodes[] = $node;
                $pageNodesById[$nodeId] = $node;
            }

            foreach ($groupIdByParent as $pid => $gid) {
                $parentShape = $shapeById[$pid] ?? null;
                $enclosing = null;
                if ($parentShape !== null && $parentShape['parentId'] !== null) {
                    $candidate = $groupIdByParent[$parentShape['parentId']] ?? null;
                    if ($candidate !== null && $candidate !== $gid) {
                        $enclosing = $candidate;
                        $groupMembers[$enclosing][] = $gid;
                    }
                }
                $grp = [
                    'id' => $gid,
                    'memberIds' => $groupMembers[$gid],
                    'parentGroupId' => $enclosing,
                    'locked' => false,
                    'layerIndex' => count($groups),
                ];
                $gName = $parentShape !== null && $parentShape['text'] !== ''
                    ? $parentShape['text']
                    : ($parentShape !== null ? $parentShape['name'] : '');
                if ($gName !== '') {
                    $grp['name'] = $gName;
                }
                $groups[] = $grp;
            }

            foreach ($pageConnectors as $conn) {
                $fromShape = $conn['beginShapeId'];
                $toShape = $conn['endShapeId'];
                $fromId = $fromShape !== null ? ($nodeIdByShapeId[$fromShape] ?? null) : null;
                $toId = $toShape !== null ? ($nodeIdByShapeId[$toShape] ?? null) : null;
                if ($fromId === null || $toId === null || $fromId === $toId) {
                    $losses[] = [
                        'code' => 'dangling-connector',
                        'page' => $pageName,
                        'pageId' => $pageId,
                        'shapeId' => $conn['id'],
                        'message' => 'Connector "'.$conn['id'].'" has unresolved or self-looping endpoints.',
                    ];

                    continue;
                }

                /** @var array<string, float> $fg */
                $fg = $pageNodesById[$fromId]['geometry'];
                /** @var array<string, float> $tg */
                $tg = $pageNodesById[$toId]['geometry'];
                $edge = [
                    'id' => 'vsdx_edge_'.Str::uuid(),
                    'from' => $fromId,
                    'to' => $toId,
                    'routing' => 'straight',
                    'locked' => false,
                    'layerIndex' => count($edges),
                    'points' => [
                        ['x' => $fg['x'] + ($fg['width'] / 2.0), 'y' => $fg['y'] + ($fg['height'] / 2.0)],
                        ['x' => $tg['x'] + ($tg['width'] / 2.0), 'y' => $tg['y'] + ($tg['height'] / 2.0)],
                    ],
                ];
                if ($conn['text'] !== '') {
                    $edge['label'] = $conn['text'];
                }
                $edges[] = $edge;
            }

            $pageOffsetY += round($safeHeightIn * $scale, 3) + 64.0;
        }

        $board = $this->engine->validateAndNormalize([
            'id' => $boardId ?? 'brd_'.Str::uuid(),
            'version' => 0,
            'nodes' => $nodes,
            'edges' => $edges,
            'groups' => $groups,
            'appliedCommandIds' => [],
            'source' => [
                'kind' => 'vsdx-import',
                'originalByteLength' => strlen($bytes),
                'originalSha256' => $sha256,
                'pageCount' => $importedPages,
                'readOnlyOriginal' => true,
            ],
        ]);

        return [
            'board' => $board,
            'losses' => $losses,
            'sha256' => $sha256,
            'page_count' => $importedPages,
        ];
    }

    /**
     * @param  array<string, string>                                 $parts
     * @return list<array{id: string, type: string, target: string}>
     */
    private function readRels(array $parts, string $basePart): array
    {
        if ($basePart === '') {
            $relsPath = '_rels/.rels';
        } else {
            $slash = strrpos($basePart, '/');
            $dir = $slash !== false ? substr($basePart, 0, $slash + 1) : '';
            $file = $slash !== false ? substr($basePart, $slash + 1) : $basePart;
            $relsPath = $dir.'_rels/'.$file.'.rels';
        }

        if (!isset($parts[$relsPath])) {
            return [];
        }

        $dom = $this->loadDom($parts[$relsPath]);
        if ($dom === null || !$dom->documentElement instanceof DOMElement) {
            return [];
        }

        $out = [];
        foreach ($this->directChildElements($dom->documentElement, 'Relationship') as $rel) {
            $mode = strtolower($rel->getAttribute('TargetMode'));
            $rawTarget = $rel->getAttribute('Target');
            if ($rawTarget === '' || $mode === 'external') {
                continue;
            }
            $out[] = [
                'id' => $rel->getAttribute('Id'),
                'type' => $rel->getAttribute('Type'),
                'target' => $this->resolveTarget($basePart, $rawTarget),
            ];
        }

        return $out;
    }

    private function resolveTarget(string $basePart, string $target): string
    {
        $normalized = str_replace('\\', '/', $target);
        if (str_starts_with($normalized, '/')) {
            return ltrim($normalized, '/');
        }
        $slash = strrpos($basePart, '/');
        $dir = $slash !== false ? substr($basePart, 0, $slash) : '';
        $combined = $dir !== '' ? $dir.'/'.$normalized : $normalized;

        $segments = [];
        foreach (explode('/', $combined) as $seg) {
            if ($seg === '' || $seg === '.') {
                continue;
            }
            if ($seg === '..') {
                if ($segments === []) {
                    throw new BoardProblem('unsafe_archive', 422, 'Relationship target escapes archive root.');
                }
                array_pop($segments);
            } else {
                $segments[] = $seg;
            }
        }

        return implode('/', $segments);
    }

    private function loadDom(string $xml): ?DOMDocument
    {
        $prev = libxml_use_internal_errors(true);
        libxml_clear_errors();
        try {
            $dom = new DOMDocument;
            $ok = $dom->loadXML($xml, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);

            return $ok ? $dom : null;
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($prev);
        }
    }

    /**
     * @return list<DOMElement>
     */
    private function directChildElements(DOMElement $parent, string $localName): array
    {
        $out = [];
        foreach ($parent->childNodes as $child) {
            if ($child instanceof DOMElement && $child->localName === $localName) {
                $out[] = $child;
            }
        }

        return $out;
    }

    private function firstDirectChild(DOMElement $parent, string $localName): ?DOMElement
    {
        foreach ($parent->childNodes as $child) {
            if ($child instanceof DOMElement && $child->localName === $localName) {
                return $child;
            }
        }

        return null;
    }

    private function attributeByLocalName(DOMElement $element, string $localName): string
    {
        foreach ($element->attributes as $attr) {
            if ($attr->localName === $localName) {
                return (string) $attr->nodeValue;
            }
        }

        return '';
    }

    /**
     * @return array<string, string>
     */
    private function cellsOf(?DOMElement $parent): array
    {
        if ($parent === null) {
            return [];
        }
        $cells = [];
        foreach ($this->directChildElements($parent, 'Cell') as $cell) {
            $n = $cell->getAttribute('N');
            if ($n !== '') {
                $cells[$n] = $cell->getAttribute('V');
            }
        }

        return $cells;
    }

    /**
     * @return array<string, array{begin?: string, end?: string}>
     */
    private function readGlue(DOMElement $pageRoot): array
    {
        $connects = $this->firstDirectChild($pageRoot, 'Connects');
        if ($connects === null) {
            return [];
        }
        $glue = [];
        foreach ($this->directChildElements($connects, 'Connect') as $conn) {
            $from = $conn->getAttribute('FromSheet');
            $to = $conn->getAttribute('ToSheet');
            $cell = $conn->getAttribute('FromCell');
            $part = $conn->getAttribute('FromPart');
            if ($from === '' || $to === '') {
                continue;
            }
            if (str_starts_with($cell, 'Begin') || $part === '9') {
                $glue[$from]['begin'] = $to;
            } elseif (str_starts_with($cell, 'End') || $part === '12') {
                $glue[$from]['end'] = $to;
            }
        }

        return $glue;
    }

    /**
     * @param array<string, string> $cells
     */
    private function classifyKind(DOMElement $shapeEl, ?string $masterName, array $cells, string $text): string
    {
        $shapeType = $shapeEl->getAttribute('Type');
        if ($shapeType === 'Foreign' || $this->firstDirectChild($shapeEl, 'ForeignData') !== null) {
            return 'image';
        }

        $candidates = [$masterName, $shapeEl->getAttribute('NameU'), $shapeEl->getAttribute('Name')];
        foreach ($candidates as $raw) {
            if (!is_string($raw) || $raw === '') {
                continue;
            }
            $normalized = strtolower(trim((string) preg_replace('/\.\d+$/', '', $raw)));
            if ($normalized === '') {
                continue;
            }
            foreach (self::NAME_KINDS as [$pattern, $kind]) {
                if (preg_match($pattern, $normalized) === 1) {
                    return $kind;
                }
            }
        }

        if ($shapeType === 'Group') {
            return 'container';
        }
        if ($text !== '' && ($cells['FillPattern'] ?? null) === '0' && ($cells['LinePattern'] ?? null) === '0') {
            return 'text';
        }

        return 'unknown';
    }

    private function cleanText(string $raw): string
    {
        $cleaned = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', '', $raw);
        $normalized = str_replace(["\r\n", "\r"], "\n", is_string($cleaned) ? $cleaned : $raw);

        return rtrim($normalized, "\n");
    }

    private function num(?string $raw, float $fallback): float
    {
        if ($raw === null || trim($raw) === '' || !is_numeric($raw)) {
            return $fallback;
        }
        $val = (float) $raw;
        if (!is_finite($val)) {
            return $fallback;
        }

        return max(-self::MAX_MAGNITUDE, min(self::MAX_MAGNITUDE, $val));
    }
}
