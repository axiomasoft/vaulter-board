<?php

declare(strict_types=1);

namespace Vaulter\Board\Http;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Operations\BoardOperations;
use Vaulter\Board\Support\BoardCanonicalJson;
use Vaulter\Drive\Http\Support\NodeRequestContext;
use Vaulter\Drive\Operations\DriveContext;
use Vaulter\Drive\Vaulter;

final readonly class BoardController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private Vaulter $vaulter,
        private BoardOperations $boards,
        private BoardProblemResponder $responder,
    ) {}

    public function store(Request $request, string $drive): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $drive): JsonResponse {
            $context = $this->resolveDriveContext($request, $drive);
            $body = $this->decodeJsonBody($request);

            $name = $body['name'] ?? null;
            if (!is_string($name)) {
                throw new BoardProblem('invalid_payload', 422, 'Board name is required.');
            }
            $parentRaw = $body['parent_id'] ?? null;
            if ($parentRaw !== null && !is_string($parentRaw) && !is_int($parentRaw)) {
                throw new BoardProblem('invalid_payload', 422, 'parent_id must be a string, integer, or null.');
            }
            $parentId = $parentRaw !== null && (string) $parentRaw !== '' ? (string) $parentRaw : null;
            $template = $body['template'] ?? 'blank';
            if (!is_string($template)) {
                throw new BoardProblem('invalid_template', 422, 'Template must be a string.');
            }

            $data = $this->boards->create($context, $name, $parentId, $template);
            $response = response()->json(['data' => $data], 201);
            if (is_string($data['etag'] ?? null) && $data['etag'] !== '') {
                $response->setEtag($data['etag']);
            }

            return $response;
        });
    }

    public function show(Request $request, string $node): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $data = $this->boards->show($context, $node);
            $response = response()->json(['data' => $data], 200);
            if (is_string($data['etag'] ?? null) && $data['etag'] !== '') {
                $response->setEtag($data['etag']);
            }

            return $response;
        });
    }

    public function commitBatch(Request $request, string $node): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $body = $this->decodeJsonBody($request);

            $ifMatchHeader = $request->header('If-Match');
            $vaulterMatchHeader = $request->header('X-Vaulter-If-Match');
            $ifMatch = is_string($ifMatchHeader) && trim($ifMatchHeader) !== ''
                ? $ifMatchHeader
                : (is_string($vaulterMatchHeader) && trim($vaulterMatchHeader) !== '' ? $vaulterMatchHeader : null);

            $batchIdRaw = $body['batch_id'] ?? $request->header('Idempotency-Key');
            if (!is_string($batchIdRaw) || trim($batchIdRaw) === '') {
                throw new BoardProblem('invalid_command_id', 422, 'batch_id or Idempotency-Key header is required.');
            }

            $opsRaw = $body['ops'] ?? null;
            if (!is_array($opsRaw) || !array_is_list($opsRaw)) {
                throw new BoardProblem('invalid_op', 422, 'ops must be a non-empty list of operations.');
            }

            /** @var list<array<string, mixed>> $ops */
            $ops = [];
            foreach ($opsRaw as $item) {
                if (!is_array($item)) {
                    throw new BoardProblem('invalid_op', 422, 'Each operation must be a JSON object.');
                }
                /** @var array<string, mixed> $typed */
                $typed = [];
                foreach ($item as $k => $v) {
                    $typed[(string) $k] = $v;
                }
                $ops[] = $typed;
            }

            $expectedVersion = null;
            if (array_key_exists('expected_version', $body) && $body['expected_version'] !== null) {
                if (!is_int($body['expected_version']) || $body['expected_version'] < 0) {
                    throw new BoardProblem('invalid_payload', 422, 'expected_version must be a non-negative integer.');
                }
                $expectedVersion = $body['expected_version'];
            }

            $data = $this->boards->commitBatch($context, $node, $batchIdRaw, $ifMatch, $ops, $expectedVersion);
            $response = response()->json(['data' => $data], 200);
            if (is_string($data['etag'] ?? null) && $data['etag'] !== '') {
                $response->setEtag($data['etag']);
            }

            return $response;
        });
    }

    public function outline(Request $request, string $node): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $data = $this->boards->outline($context, $node);

            return response()->json(['data' => $data], 200);
        });
    }

    private function resolveDriveContext(Request $request, string $drive): DriveContext
    {
        $handle = $this->vaulter->findDriveById($drive);
        if ($handle === null) {
            throw new BoardProblem('resource_unavailable', 404, 'Drive resource is unavailable.');
        }
        $rootId = $handle->model()->root_node_id;
        if ((!is_string($rootId) && !is_int($rootId)) || (string) $rootId === '') {
            throw new BoardProblem('resource_unavailable', 404, 'Drive root node is unavailable.');
        }

        return $this->contexts->resolve($request, (string) $rootId);
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeJsonBody(Request $request): array
    {
        $maxConfig = config('vaulter-board.max_body_bytes', 2 * 1024 * 1024);
        $maxBytes = is_int($maxConfig) && $maxConfig > 0 ? $maxConfig : 2 * 1024 * 1024;
        $raw = $request->getContent();
        if (strlen($raw) > $maxBytes) {
            throw new BoardProblem('payload_too_large', 413, 'Request body exceeds maximum allowed size of '.$maxBytes.' bytes.');
        }

        return BoardCanonicalJson::decodeObject($raw);
    }
}
