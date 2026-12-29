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

final readonly class BoardExchangeController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private Vaulter $vaulter,
        private BoardOperations $boards,
        private BoardProblemResponder $responder,
    ) {}

    public function importVsdx(Request $request, string $drive): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $drive): JsonResponse {
            $context = $this->resolveDriveContext($request, $drive);

            $maxImportConfig = config('vaulter-board.max_import_bytes', 32 * 1024 * 1024);
            $maxImportBytes = is_int($maxImportConfig) && $maxImportConfig > 0 ? $maxImportConfig : 32 * 1024 * 1024;
            $maxEnvelopeBytes = (int) ceil($maxImportBytes * 1.4) + 65_536;
            $raw = $request->getContent();
            if (strlen($raw) > $maxEnvelopeBytes) {
                throw new BoardProblem('payload_too_large', 413, 'Import payload exceeds maximum allowed size.');
            }

            $body = BoardCanonicalJson::decodeObject($raw);
            $name = $body['name'] ?? null;
            $contentB64 = $body['content_b64'] ?? null;
            $requestKey = $body['request_key'] ?? $request->header('Idempotency-Key');

            if (!is_string($name) || !is_string($contentB64) || !is_string($requestKey) || trim($requestKey) === '') {
                throw new BoardProblem('invalid_payload', 422, 'name, content_b64, and request_key (or Idempotency-Key) are required.');
            }

            $parentRaw = $body['parent_id'] ?? null;
            if ($parentRaw !== null && !is_string($parentRaw) && !is_int($parentRaw)) {
                throw new BoardProblem('invalid_payload', 422, 'parent_id must be a string, integer, or null.');
            }
            $parentId = $parentRaw !== null && (string) $parentRaw !== '' ? (string) $parentRaw : null;

            $decoded = base64_decode($contentB64, true);
            if (!is_string($decoded) || $decoded === '') {
                throw new BoardProblem('invalid_payload', 422, 'content_b64 must be valid non-empty base64.');
            }

            $data = $this->boards->importVsdx($context, $name, $decoded, $requestKey, $parentId);
            $status = ($data['created'] ?? false) === true ? 201 : 200;
            $response = response()->json(['data' => $data], $status);
            if (is_string($data['etag'] ?? null) && $data['etag'] !== '') {
                $response->setEtag($data['etag']);
            }

            return $response;
        });
    }

    public function export(Request $request, string $node): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);

            $maxConfig = config('vaulter-board.max_body_bytes', 2 * 1024 * 1024);
            $maxBytes = is_int($maxConfig) && $maxConfig > 0 ? $maxConfig : 2 * 1024 * 1024;
            $raw = $request->getContent();
            if (strlen($raw) > $maxBytes) {
                throw new BoardProblem('payload_too_large', 413, 'Request body exceeds maximum allowed size.');
            }

            $body = BoardCanonicalJson::decodeObject($raw);
            $format = $body['format'] ?? null;
            if (!is_string($format)) {
                throw new BoardProblem('invalid_format', 422, 'Export format must be svg, json, or mermaid.');
            }
            $direction = $body['direction'] ?? 'LR';
            if (!is_string($direction)) {
                throw new BoardProblem('invalid_payload', 422, 'Mermaid direction must be a string.');
            }

            $data = $this->boards->export($context, $node, $format, $direction);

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
}
