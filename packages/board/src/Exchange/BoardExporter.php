<?php

declare(strict_types=1);

namespace Vaulter\Board\Exchange;

use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Support\BoardCanonicalJson;

final class BoardExporter
{
    private const string SAFE_COLOR_PATTERN = '/^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|transparent|none)$/D';

    /**
     * @param  array<string, mixed>                                      $board
     * @return array{format: string, mime_type: string, content: string}
     */
    public function export(array $board, string $format, string $direction = 'LR'): array
    {
        return match ($format) {
            'json' => [
                'format' => 'json',
                'mime_type' => 'application/vnd.vaulter.board+json',
                'content' => BoardCanonicalJson::encode($board),
            ],
            'svg' => [
                'format' => 'svg',
                'mime_type' => 'image/svg+xml',
                'content' => $this->toSvg($board),
            ],
            'mermaid' => [
                'format' => 'mermaid',
                'mime_type' => 'text/vnd.mermaid',
                'content' => $this->toMermaid($board, $direction),
            ],
            default => throw new BoardProblem('invalid_format', 422, 'Unsupported export format "'.$format.'".'),
        };
    }

    /**
     * Render XSS-safe SVG covering all 19 board node shapes, arrowheads, edges, labels, and groups.
     *
     * @param array<string, mixed> $board
     */
    public function toSvg(array $board): string
    {
        /** @var list<array<string, mixed>> $nodes */
        $nodes = is_array($board['nodes'] ?? null) ? $board['nodes'] : [];
        /** @var list<array<string, mixed>> $edges */
        $edges = is_array($board['edges'] ?? null) ? $board['edges'] : [];
        /** @var list<array<string, mixed>> $groups */
        $groups = is_array($board['groups'] ?? null) ? $board['groups'] : [];

        $pad = 40.0;
        $minX = 0.0;
        $minY = 0.0;
        $maxX = 800.0;
        $maxY = 600.0;
        if ($nodes !== []) {
            $xs = array_map(fn (array $n): float => $this->geomFloat($n, 'x'), $nodes);
            $ys = array_map(fn (array $n): float => $this->geomFloat($n, 'y'), $nodes);
            $rxs = array_map(fn (array $n): float => $this->geomFloat($n, 'x') + $this->geomFloat($n, 'width'), $nodes);
            $bys = array_map(fn (array $n): float => $this->geomFloat($n, 'y') + $this->geomFloat($n, 'height'), $nodes);
            $minX = min($xs);
            $minY = min($ys);
            $maxX = max($rxs);
            $maxY = max($bys);
        }

        $vbX = $minX - $pad;
        $vbY = $minY - $pad;
        $vbW = max(200.0, ($maxX - $minX) + ($pad * 2.0));
        $vbH = max(200.0, ($maxY - $minY) + ($pad * 2.0));

        $defs = '<defs>'
            .'<marker id="vb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            .'<path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="#253247" stroke-width="1.6"/>'
            .'</marker>'
            .'<marker id="vb-triangle" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            .'<polygon points="0,1 10,5 0,9" fill="#253247"/>'
            .'</marker>'
            .'<marker id="vb-diamond" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="8" markerHeight="8" orient="auto-start-reverse">'
            .'<polygon points="1,6 6,1 11,6 6,11" fill="#ffffff" stroke="#253247" stroke-width="1.5"/>'
            .'</marker>'
            .'<marker id="vb-circle" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto">'
            .'<circle cx="5" cy="5" r="3.5" fill="#ffffff" stroke="#253247" stroke-width="1.5"/>'
            .'</marker>'
            .'</defs>';

        $nodesById = [];
        foreach ($nodes as $node) {
            if (is_string($node['id'] ?? null)) {
                $nodesById[$node['id']] = $node;
            }
        }

        $groupSvg = '';
        foreach ($groups as $group) {
            /** @var list<string> $memberIds */
            $memberIds = is_array($group['memberIds'] ?? null) ? $group['memberIds'] : [];
            $members = [];
            foreach ($memberIds as $mid) {
                if (isset($nodesById[$mid])) {
                    $members[] = $nodesById[$mid];
                }
            }
            if ($members === []) {
                continue;
            }
            $gx1 = min(array_map(fn (array $n): float => $this->geomFloat($n, 'x'), $members)) - 12.0;
            $gy1 = min(array_map(fn (array $n): float => $this->geomFloat($n, 'y'), $members)) - 12.0;
            $gx2 = max(array_map(fn (array $n): float => $this->geomFloat($n, 'x') + $this->geomFloat($n, 'width'), $members)) + 12.0;
            $gy2 = max(array_map(fn (array $n): float => $this->geomFloat($n, 'y') + $this->geomFloat($n, 'height'), $members)) + 12.0;
            $gid = $this->esc($this->strVal($group['id'] ?? ''));
            $gName = is_string($group['name'] ?? null) && $group['name'] !== ''
                ? '<text x="'.($gx1 + 8.0).'" y="'.($gy1 - 4.0).'" font-size="11" fill="#475569">'.$this->esc($group['name']).'</text>'
                : '';
            $groupSvg .= '<g data-group-id="'.$gid.'">'
                .'<rect x="'.$gx1.'" y="'.$gy1.'" width="'.($gx2 - $gx1).'" height="'.($gy2 - $gy1).'" rx="8" fill="none" stroke="#64748b" stroke-width="1.25" stroke-dasharray="6 4"/>'
                .$gName.'</g>';
        }

        usort($edges, fn (array $a, array $b): int => $this->numFloat($a['layerIndex'] ?? 0) <=> $this->numFloat($b['layerIndex'] ?? 0));
        $edgeSvg = '';
        foreach ($edges as $edge) {
            /** @var list<array{x: float|int, y: float|int}> $pts */
            $pts = is_array($edge['points'] ?? null) ? $edge['points'] : [];
            if (count($pts) < 2) {
                continue;
            }
            $routing = is_string($edge['routing'] ?? null) ? $edge['routing'] : 'straight';
            if ($routing === 'curved' && count($pts) === 3) {
                $d = 'M '.$pts[0]['x'].' '.$pts[0]['y'].' Q '.$pts[1]['x'].' '.$pts[1]['y'].' '.$pts[2]['x'].' '.$pts[2]['y'];
            } else {
                $parts = ['M '.$pts[0]['x'].' '.$pts[0]['y']];
                for ($i = 1; $i < count($pts); $i++) {
                    $parts[] = 'L '.$pts[$i]['x'].' '.$pts[$i]['y'];
                }
                $d = implode(' ', $parts);
            }
            $style = is_array($edge['style'] ?? null) ? $edge['style'] : [];
            $stroke = $this->safeColor($style['stroke'] ?? null, '#253247');
            $strokeWidth = is_numeric($style['strokeWidth'] ?? null) ? (float) $style['strokeWidth'] : 2.0;
            $endHead = is_string($edge['endHead'] ?? null) ? $edge['endHead'] : 'arrow';
            $markerEnd = $endHead !== 'none' ? ' marker-end="url(#vb-'.$this->esc($endHead).')"' : '';
            $labelSvg = '';
            if (is_string($edge['label'] ?? null) && $edge['label'] !== '') {
                $mid = $pts[(int) floor(count($pts) / 2)];
                $labelSvg = '<text x="'.$mid['x'].'" y="'.((float) $mid['y'] - 6.0).'" text-anchor="middle" font-size="11" fill="#1e293b">'.$this->esc($edge['label']).'</text>';
            }
            $edgeSvg .= '<g data-edge-id="'.$this->esc($this->strVal($edge['id'] ?? '')).'">'
                .'<path d="'.$d.'" fill="none" stroke="'.$stroke.'" stroke-width="'.$strokeWidth.'"'.$markerEnd.'/>'
                .$labelSvg.'</g>';
        }

        usort($nodes, fn (array $a, array $b): int => $this->numFloat($a['layerIndex'] ?? 0) <=> $this->numFloat($b['layerIndex'] ?? 0));
        $nodeSvg = '';
        foreach ($nodes as $node) {
            $x = $this->geomFloat($node, 'x');
            $y = $this->geomFloat($node, 'y');
            $w = $this->geomFloat($node, 'width');
            $h = $this->geomFloat($node, 'height');
            $rot = $this->geomFloat($node, 'rotation');
            $kind = is_string($node['kind'] ?? null) ? $node['kind'] : 'rectangle';
            $style = is_array($node['style'] ?? null) ? $node['style'] : [];
            $textColor = $this->safeColor($style['textColor'] ?? null, '#1f2937');
            $fontSize = is_numeric($style['fontSize'] ?? null) ? (float) $style['fontSize'] : 12.0;
            $textY = ($kind === 'frame' || $kind === 'swimlane') ? 16.0 : ($h / 2.0);
            $text = is_string($node['text'] ?? null) ? $node['text'] : '';

            $nodeSvg .= '<g data-node-id="'.$this->esc($this->strVal($node['id'] ?? '')).'" data-node-kind="'.$this->esc($kind)
                .'" transform="translate('.$x.', '.$y.') rotate('.$rot.', '.($w / 2.0).', '.($h / 2.0).')">'
                .$this->nodeShapeSvg($kind, $w, $h, $style)
                .'<text x="'.($w / 2.0).'" y="'.$textY.'" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, sans-serif" font-size="'.$fontSize.'" fill="'.$textColor.'">'
                .$this->esc($text).'</text></g>';
        }

        return '<?xml version="1.0" encoding="UTF-8"?>'."\n"
            .'<svg xmlns="http://www.w3.org/2000/svg" viewBox="'.$vbX.' '.$vbY.' '.$vbW.' '.$vbH.'" width="'.$vbW.'" height="'.$vbH.'" role="img" aria-label="Vaulter Board Diagram">'
            .$defs
            .'<rect x="'.$vbX.'" y="'.$vbY.'" width="'.$vbW.'" height="'.$vbH.'" fill="#ffffff"/>'
            .'<g class="vaulter-board-groups">'.$groupSvg.'</g>'
            .'<g class="vaulter-board-edges">'.$edgeSvg.'</g>'
            .'<g class="vaulter-board-nodes">'.$nodeSvg.'</g>'
            .'</svg>';
    }

    /**
     * @param array<string, mixed> $board
     */
    public function toMermaid(array $board, string $direction = 'LR'): string
    {
        $dir = in_array($direction, ['TD', 'LR', 'RL', 'BT'], true) ? $direction : 'LR';
        /** @var list<array<string, mixed>> $nodes */
        $nodes = is_array($board['nodes'] ?? null) ? $board['nodes'] : [];
        /** @var list<array<string, mixed>> $edges */
        $edges = is_array($board['edges'] ?? null) ? $board['edges'] : [];

        $lines = ['flowchart '.$dir];
        /** @var array<string, string> $mmdIds */
        $mmdIds = [];
        foreach ($nodes as $idx => $node) {
            $rawId = is_string($node['id'] ?? null) ? $node['id'] : 'n'.$idx;
            $clean = preg_replace('/[^A-Za-z0-9_]/', '_', $rawId);
            $safe = is_string($clean) && preg_match('/^[A-Za-z_]/', $clean) === 1 ? $clean : 'n_'.$idx.'_'.$clean;
            $mmdIds[$rawId] = $safe;
            $text = is_string($node['text'] ?? null) && $node['text'] !== '' ? $node['text'] : $rawId;
            $escaped = str_replace(['"', "\r\n", "\n"], ['&quot;', '<br/>', '<br/>'], $text);
            $kind = is_string($node['kind'] ?? null) ? $node['kind'] : 'rectangle';
            $lines[] = '  '.match ($kind) {
                'roundedRectangle' => $safe.'("'.$escaped.'")',
                'terminator' => $safe.'(["'.$escaped.'"])',
                'ellipse' => $safe.'(("'.$escaped.'"))',
                'diamond' => $safe.'{"'.$escaped.'"}',
                'hexagon' => $safe.'{{"'.$escaped.'"}}',
                'cylinder' => $safe.'[("'.$escaped.'")]',
                'parallelogram' => $safe.'[/"'.$escaped.'"/]',
                default => $safe.'["'.$escaped.'"]',
            };
        }

        foreach ($edges as $edge) {
            $from = is_string($edge['from'] ?? null) ? ($mmdIds[$edge['from']] ?? null) : null;
            $to = is_string($edge['to'] ?? null) ? ($mmdIds[$edge['to']] ?? null) : null;
            if ($from === null || $to === null) {
                continue;
            }
            $label = is_string($edge['label'] ?? null) && $edge['label'] !== ''
                ? '|"'.str_replace(['"', "\r\n", "\n"], ['&quot;', '<br/>', '<br/>'], $edge['label']).'"|'
                : '';
            $lines[] = '  '.$from.' -->'.$label.' '.$to;
        }

        return implode("\n", $lines)."\n";
    }

    /**
     * @param array<mixed, mixed> $style
     */
    private function nodeShapeSvg(string $kind, float $w, float $h, array $style): string
    {
        $defaultFill = match ($kind) {
            'note' => '#fef9c3',
            'frame', 'container' => '#f8fafc',
            'swimlane' => '#f1f5f9',
            'comment' => '#eff6ff',
            'unknown' => '#fef3c7',
            'text' => 'none',
            'image' => '#e2e8f0',
            'diamond' => '#eef2ff',
            'cylinder' => '#ecfeff',
            'cloud' => '#f0f9ff',
            default => '#ffffff',
        };
        $fill = $this->safeColor($style['fill'] ?? null, $defaultFill);
        $stroke = $this->safeColor($style['stroke'] ?? null, $kind === 'text' ? 'none' : ($kind === 'unknown' ? '#b45309' : '#253247'));
        $sw = is_numeric($style['strokeWidth'] ?? null) ? (float) $style['strokeWidth'] : ($kind === 'text' ? 0.0 : 1.5);
        $dash = ($kind === 'unknown' || $kind === 'container') ? ' stroke-dasharray="5 4"' : '';
        $attrs = 'fill="'.$fill.'" stroke="'.$stroke.'" stroke-width="'.$sw.'"'.$dash;

        return match ($kind) {
            'roundedRectangle' => '<rect width="'.$w.'" height="'.$h.'" rx="'.min(12.0, $w / 4.0, $h / 4.0).'" '.$attrs.'/>',
            'terminator' => '<rect width="'.$w.'" height="'.$h.'" rx="'.(min($w, $h) / 2.0).'" '.$attrs.'/>',
            'ellipse' => '<ellipse cx="'.($w / 2.0).'" cy="'.($h / 2.0).'" rx="'.($w / 2.0).'" ry="'.($h / 2.0).'" '.$attrs.'/>',
            'diamond' => '<polygon points="'.($w / 2.0).',0 '.$w.','.($h / 2.0).' '.($w / 2.0).','.$h.' 0,'.($h / 2.0).'" '.$attrs.'/>',
            'parallelogram' => '<polygon points="'.min($w * 0.2, 24.0).',0 '.$w.',0 '.($w - min($w * 0.2, 24.0)).','.$h.' 0,'.$h.'" '.$attrs.'/>',
            'hexagon' => '<polygon points="'.min($w * 0.22, 24.0).',0 '.($w - min($w * 0.22, 24.0)).',0 '.$w.','.($h / 2.0).' '.($w - min($w * 0.22, 24.0)).','.$h.' '.min($w * 0.22, 24.0).','.$h.' 0,'.($h / 2.0).'" '.$attrs.'/>',
            'triangle' => '<polygon points="'.($w / 2.0).',0 '.$w.','.$h.' 0,'.$h.'" '.$attrs.'/>',
            'cylinder' => '<path d="M 0 '.min($h * 0.16, 14.0).' L 0 '.($h - min($h * 0.16, 14.0)).' A '.($w / 2.0).' '.min($h * 0.16, 14.0).' 0 0 0 '.$w.' '.($h - min($h * 0.16, 14.0)).' L '.$w.' '.min($h * 0.16, 14.0).' A '.($w / 2.0).' '.min($h * 0.16, 14.0).' 0 0 0 0 '.min($h * 0.16, 14.0).' Z" '.$attrs.'/>'
                .'<ellipse cx="'.($w / 2.0).'" cy="'.min($h * 0.16, 14.0).'" rx="'.($w / 2.0).'" ry="'.min($h * 0.16, 14.0).'" fill="'.$fill.'" stroke="'.$stroke.'" stroke-width="'.$sw.'"/>',
            'document' => '<path d="M 0 0 L '.$w.' 0 L '.$w.' '.($h - min($h * 0.15, 14.0)).' Q '.($w * 0.75).' '.($h - min($h * 0.15, 14.0) * 2.0).' '.($w / 2.0).' '.($h - min($h * 0.15, 14.0)).' T 0 '.($h - min($h * 0.15, 14.0)).' Z" '.$attrs.'/>',
            'cloud' => '<path d="M '.($w * 0.25).' '.($h * 0.8).' C '.($w * 0.05).' '.($h * 0.8).', '.($w * 0.02).' '.($h * 0.5).', '.($w * 0.18).' '.($h * 0.45).' C '.($w * 0.15).' '.($h * 0.2).', '.($w * 0.42).' '.($h * 0.1).', '.($w * 0.55).' '.($h * 0.25).' C '.($w * 0.7).' '.($h * 0.1).', '.($w * 0.92).' '.($h * 0.25).', '.($w * 0.85).' '.($h * 0.48).' C '.($w * 0.98).' '.($h * 0.55).', '.($w * 0.94).' '.($h * 0.8).', '.($w * 0.76).' '.($h * 0.8).' Z" '.$attrs.'/>',
            'note' => '<path d="M 0 0 L '.($w - min(16.0, $w * 0.2, $h * 0.2)).' 0 L '.$w.' '.min(16.0, $w * 0.2, $h * 0.2).' L '.$w.' '.$h.' L 0 '.$h.' Z" '.$attrs.'/>',
            'frame' => '<rect width="'.$w.'" height="'.$h.'" rx="6" '.$attrs.'/><line x1="0" y1="'.min(28.0, $h * 0.3).'" x2="'.$w.'" y2="'.min(28.0, $h * 0.3).'" stroke="'.$stroke.'" stroke-width="'.$sw.'"/>',
            'swimlane' => '<rect width="'.$w.'" height="'.$h.'" '.$attrs.'/><rect width="'.$w.'" height="'.min(32.0, $h * 0.3).'" fill="#e2e8f0" stroke="'.$stroke.'" stroke-width="'.$sw.'"/>',
            'comment' => '<path d="M 8 0 H '.($w - 8.0).' Q '.$w.' 0 '.$w.' 8 V '.max(0.0, $h - min(12.0, $h * 0.25) - 8.0).' Q '.$w.' '.max(0.0, $h - min(12.0, $h * 0.25)).' '.($w - 8.0).' '.max(0.0, $h - min(12.0, $h * 0.25)).' H 24 L 10 '.$h.' L 14 '.max(0.0, $h - min(12.0, $h * 0.25)).' H 8 Q 0 '.max(0.0, $h - min(12.0, $h * 0.25)).' 0 '.max(0.0, $h - min(12.0, $h * 0.25) - 8.0).' V 8 Q 0 0 8 0 Z" '.$attrs.'/>',
            'image' => '<rect width="'.$w.'" height="'.$h.'" rx="4" '.$attrs.'/><line x1="0" y1="0" x2="'.$w.'" y2="'.$h.'" stroke="'.$stroke.'" stroke-width="1" stroke-opacity="0.35"/><line x1="'.$w.'" y1="0" x2="0" y2="'.$h.'" stroke="'.$stroke.'" stroke-width="1" stroke-opacity="0.35"/>',
            'text' => '<rect width="'.$w.'" height="'.$h.'" fill="none" stroke="none"/>',
            default => '<rect width="'.$w.'" height="'.$h.'" '.$attrs.'/>',
        };
    }

    private function safeColor(mixed $candidate, string $fallback): string
    {
        return is_string($candidate) && preg_match(self::SAFE_COLOR_PATTERN, $candidate) === 1 ? $candidate : $fallback;
    }

    private function esc(string $value): string
    {
        $clean = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', '', $value);

        return htmlspecialchars(is_string($clean) ? $clean : $value, ENT_XML1 | ENT_QUOTES, 'UTF-8');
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
}
