<?php

declare(strict_types=1);

namespace Vaulter\Board\Http;

use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Vaulter\Board\Data\BoardProblem;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;

final class BoardProblemResponder
{
    private const array TITLES = [
        400 => 'Bad Request',
        403 => 'Forbidden',
        404 => 'Not Found',
        409 => 'Conflict',
        412 => 'Precondition Failed',
        413 => 'Payload Too Large',
        422 => 'Unprocessable Content',
        428 => 'Precondition Required',
        503 => 'Service Unavailable',
    ];

    /**
     * @param Closure(): JsonResponse $callback
     */
    public function run(Request $request, Closure $callback): JsonResponse
    {
        try {
            $response = $callback();
            $response->headers->set('Cache-Control', 'private, no-store');
            $response->headers->set('X-Vaulter-Api-Version', '1');

            return $response;
        } catch (NodeNotFoundException) {
            return $this->problem($request, new BoardProblem('resource_unavailable', 404, 'Board resource is unavailable.'));
        } catch (BoardProblem $problem) {
            return $this->problem($request, $problem);
        }
    }

    public function problem(Request $request, BoardProblem $problem): JsonResponse
    {
        $requestIdHeader = $request->header('X-Request-Id');
        $requestId = is_string($requestIdHeader) && trim($requestIdHeader) !== ''
            ? trim($requestIdHeader)
            : (string) Str::uuid();

        $title = self::TITLES[$problem->status] ?? 'Error';

        return response()->json([
            'type' => 'https://vaulter.dev/problems/'.str_replace('_', '-', $problem->problemCode),
            'title' => $title,
            'status' => $problem->status,
            'code' => $problem->problemCode,
            'detail' => $problem->detail,
            'retryable' => $problem->retryable,
            'request_id' => $requestId,
            'meta' => $this->redactMeta($problem->meta),
        ], $problem->status, [
            'Content-Type' => 'application/problem+json',
            'Cache-Control' => 'private, no-store',
            'X-Vaulter-Api-Version' => '1',
        ]);
    }

    /**
     * @param  array<string, mixed> $meta
     * @return array<string, mixed>
     */
    private function redactMeta(array $meta): array
    {
        $out = [];
        foreach ($meta as $key => $val) {
            $lower = strtolower($key);
            if (str_contains($lower, 'secret') || str_contains($lower, 'token') || str_contains($lower, 'password')) {
                $out[$key] = '[redacted]';

                continue;
            }
            $out[$key] = is_scalar($val) || $val === null ? $val : '[omitted]';
        }

        return $out;
    }
}
