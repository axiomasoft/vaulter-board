<?php

declare(strict_types=1);

namespace Vaulter\Board\Http;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Vaulter\Board\Data\BoardProblem;
use Vaulter\Board\Operations\BoardOperations;
use Vaulter\Board\Support\BoardCanonicalJson;
use Vaulter\Drive\Http\Support\NodeRequestContext;

final readonly class BoardCommentController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private BoardOperations $boards,
        private BoardProblemResponder $responder,
    ) {}

    public function index(Request $request, string $node): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $data = $this->boards->listComments($context, $node);

            return response()->json(['data' => $data], 200);
        });
    }

    public function store(Request $request, string $node): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $body = $this->decodeBody($request);

            $targetType = $body['target_type'] ?? null;
            $commentBody = $body['body'] ?? null;
            if (!is_string($targetType) || !is_string($commentBody)) {
                throw new BoardProblem('invalid_payload', 422, 'target_type and body are required.');
            }
            $targetId = $body['target_id'] ?? null;
            if ($targetId !== null && !is_string($targetId)) {
                throw new BoardProblem('invalid_payload', 422, 'target_id must be a string or null.');
            }
            $anchorXRaw = $body['anchor_x'] ?? 0.0;
            $anchorYRaw = $body['anchor_y'] ?? 0.0;
            if ((!is_int($anchorXRaw) && !is_float($anchorXRaw)) || (!is_int($anchorYRaw) && !is_float($anchorYRaw))) {
                throw new BoardProblem('invalid_geometry', 422, 'anchor_x and anchor_y must be numbers.');
            }

            $data = $this->boards->createComment(
                context: $context,
                nodeId: $node,
                targetType: $targetType,
                targetId: $targetId,
                anchorX: (float) $anchorXRaw,
                anchorY: (float) $anchorYRaw,
                body: $commentBody,
            );

            return response()->json(['data' => $data], 201);
        });
    }

    public function update(Request $request, string $node, string $comment): JsonResponse
    {
        return $this->responder->run($request, function () use ($request, $node, $comment): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $body = $this->decodeBody($request);

            $commentBody = null;
            if (array_key_exists('body', $body)) {
                if (!is_string($body['body'])) {
                    throw new BoardProblem('invalid_payload', 422, 'body must be a string.');
                }
                $commentBody = $body['body'];
            }
            $resolved = null;
            if (array_key_exists('resolved', $body)) {
                if (!is_bool($body['resolved'])) {
                    throw new BoardProblem('invalid_payload', 422, 'resolved must be a boolean.');
                }
                $resolved = $body['resolved'];
            }

            $data = $this->boards->updateComment($context, $node, $comment, $commentBody, $resolved);

            return response()->json(['data' => $data], 200);
        });
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeBody(Request $request): array
    {
        $maxConfig = config('vaulter-board.max_body_bytes', 2 * 1024 * 1024);
        $maxBytes = is_int($maxConfig) && $maxConfig > 0 ? $maxConfig : 2 * 1024 * 1024;
        $raw = $request->getContent();
        if (strlen($raw) > $maxBytes) {
            throw new BoardProblem('payload_too_large', 413, 'Request body exceeds maximum allowed size.');
        }

        return BoardCanonicalJson::decodeObject($raw);
    }
}
