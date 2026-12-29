<?php

declare(strict_types=1);

namespace Vaulter\Board\Exchange;

use Vaulter\Board\Data\BoardProblem;
use XMLReader;
use ZipArchive;

/**
 * Inspects a VSDX ZIP archive in bounded memory without unpacking to disk.
 * Enforces chmod 0600 on temp files, entry count/size/ratio quotas,
 * symlink rejection, duplicate-name rejection, path-traversal blocking,
 * and XML XXE/DTD/XInclude/element-count budgets.
 */
final class VsdxArchiveGuard
{
    public const int MAX_ENTRIES = 2_000;

    public const int MAX_ENTRY_BYTES = 16 * 1024 * 1024;

    public const int MAX_TOTAL_BYTES = 64 * 1024 * 1024;

    public const int MAX_RATIO = 100;

    public const int MAX_RELS_BYTES = 256 * 1024;

    public const int MAX_XML_ELEMENTS = 250_000;

    private const int S_IFMT = 0170000;

    private const int S_IFREG = 0100000;

    private const int S_IFDIR = 0040000;

    private const int S_IFLNK = 0120000;

    private const string XINCLUDE_NS = 'http://www.w3.org/2001/XInclude';

    /**
     * Validate raw VSDX bytes and return a safe map of normalized entry path => contents.
     *
     * @return array<string, string>
     */
    public function inspectAndRead(string $bytes, int $maxXmlElements = self::MAX_XML_ELEMENTS): array
    {
        if (strlen($bytes) < 22) {
            throw new BoardProblem('unsafe_archive', 422, 'Uploaded file is too small to be a valid VSDX archive.');
        }

        $tmp = tempnam(sys_get_temp_dir(), 'vbd_');
        if ($tmp === false) {
            throw new BoardProblem('runtime_failed', 503, 'Unable to allocate temporary inspection file.', retryable: true);
        }

        try {
            @chmod($tmp, 0600);
            $written = file_put_contents($tmp, $bytes);
            if ($written === false || $written !== strlen($bytes)) {
                throw new BoardProblem('runtime_failed', 503, 'Unable to write archive for inspection.', retryable: true);
            }

            $zip = new ZipArchive;
            $opened = $zip->open($tmp, ZipArchive::RDONLY | ZipArchive::CHECKCONS);
            if ($opened !== true) {
                throw new BoardProblem('unsafe_archive', 422, 'Uploaded file is not a valid ZIP archive.');
            }

            try {
                return $this->readSafeEntries($zip, $maxXmlElements);
            } finally {
                $zip->close();
            }
        } finally {
            @unlink($tmp);
        }
    }

    /**
     * @return array<string, string>
     */
    private function readSafeEntries(ZipArchive $zip, int $maxXmlElements): array
    {
        $count = $zip->numFiles;
        if ($count > self::MAX_ENTRIES) {
            throw new BoardProblem('limit_exceeded', 413, 'VSDX archive exceeds maximum entry count.');
        }

        /** @var array<string, true> $seen */
        $seen = [];
        /** @var list<array{index: int, name: string, size: int, is_rels: bool, is_xml: bool}> $entries */
        $entries = [];
        $declaredTotal = 0;

        for ($i = 0; $i < $count; $i++) {
            $stat = $zip->statIndex($i, ZipArchive::FL_ENC_RAW);
            if (!is_array($stat)) {
                throw new BoardProblem('unsafe_archive', 422, 'Corrupt ZIP entry header.');
            }

            $rawName = $stat['name'];
            $normalized = $this->assertSafeName($rawName, $seen);
            $this->assertSafeExternalAttrs($zip, $i, $rawName);

            $size = $stat['size'];
            $compSize = $stat['comp_size'];
            if ($size < 0 || $compSize < 0 || $size > self::MAX_ENTRY_BYTES || $compSize > self::MAX_ENTRY_BYTES) {
                throw new BoardProblem('limit_exceeded', 413, 'VSDX archive entry exceeds maximum byte size.');
            }

            $declaredTotal += $size;
            if ($declaredTotal > self::MAX_TOTAL_BYTES) {
                throw new BoardProblem('limit_exceeded', 413, 'VSDX archive exceeds total uncompressed budget.');
            }
            if ($size > 0 && ($compSize === 0 || ($size / $compSize) > self::MAX_RATIO)) {
                throw new BoardProblem('limit_exceeded', 413, 'VSDX archive compression ratio exceeds safety limit.');
            }
            if (str_ends_with($rawName, '/')) {
                continue;
            }

            $lower = strtolower($normalized);
            $isRels = str_ends_with($lower, '.rels');
            $isXml = str_ends_with($lower, '.xml');
            if ($isRels && $size > self::MAX_RELS_BYTES) {
                throw new BoardProblem('unsafe_archive', 422, 'Relationship part exceeds maximum size.');
            }

            $entries[] = [
                'index' => $i,
                'name' => $normalized,
                'size' => $size,
                'is_rels' => $isRels,
                'is_xml' => $isXml,
            ];
        }

        /** @var array<string, string> $parts */
        $parts = [];
        $actualTotal = 0;
        $totalElements = 0;

        foreach ($entries as $entry) {
            $remaining = self::MAX_TOTAL_BYTES - $actualTotal;
            $content = $this->readBoundedEntry($zip, $entry['index'], $entry['name'], $entry['size'], $remaining);
            $actualTotal += strlen($content);

            if ($entry['is_xml'] || $entry['is_rels']) {
                $this->inspectXml($content, $entry['name'], $totalElements, $maxXmlElements);
            }
            $parts[$entry['name']] = $content;
        }

        return $parts;
    }

    /**
     * @param array<string, true> $seen
     */
    private function assertSafeName(string $name, array &$seen): string
    {
        if ($name === '' || str_contains($name, "\0") || !mb_check_encoding($name, 'UTF-8')) {
            throw new BoardProblem('unsafe_archive', 422, 'Archive contains an invalid entry name.');
        }
        if (str_starts_with($name, '/') || str_contains($name, '\\')
            || preg_match('/^[A-Za-z]:/', $name) === 1
            || preg_match('#(?:^|/)\.\.(?:/|$)#', $name) === 1) {
            throw new BoardProblem('unsafe_archive', 422, 'Archive contains an unsafe entry path.');
        }

        $trimmed = rtrim($name, '/');
        $key = strtolower($trimmed);
        if ($key === '' || isset($seen[$key])) {
            throw new BoardProblem('unsafe_archive', 422, 'Archive contains duplicate or empty entry names.');
        }
        $seen[$key] = true;

        return $trimmed;
    }

    private function assertSafeExternalAttrs(ZipArchive $zip, int $index, string $name): void
    {
        $opsys = 0;
        $attr = 0;
        if (!$zip->getExternalAttributesIndex($index, $opsys, $attr) || !is_int($attr)) {
            return;
        }
        $mode = ($attr >> 16) & self::S_IFMT;
        if ($mode === self::S_IFLNK) {
            throw new BoardProblem('unsafe_archive', 422, 'Archive entry "'.$name.'" is a disallowed symbolic link.');
        }
        if (!in_array($mode, [0, self::S_IFREG, self::S_IFDIR], true)) {
            throw new BoardProblem('unsafe_archive', 422, 'Archive entry "'.$name.'" has a disallowed file type.');
        }
    }

    private function readBoundedEntry(ZipArchive $zip, int $index, string $name, int $expectedSize, int $remainingTotal): string
    {
        $stream = $zip->getStreamIndex($index);
        if (!is_resource($stream)) {
            throw new BoardProblem('unsafe_archive', 422, 'Unable to read entry "'.$name.'" from archive.');
        }

        $buf = '';
        $received = 0;
        try {
            while (!feof($stream)) {
                $chunk = fread($stream, 65_536);
                if ($chunk === false) {
                    throw new BoardProblem('unsafe_archive', 422, 'Corrupt stream in archive entry "'.$name.'".');
                }
                if ($chunk === '') {
                    continue;
                }
                $received += strlen($chunk);
                if ($received > $expectedSize || $received > self::MAX_ENTRY_BYTES || $received > $remainingTotal) {
                    throw new BoardProblem('limit_exceeded', 413, 'Archive entry "'.$name.'" exceeded declared size budget.');
                }
                $buf .= $chunk;
            }
        } finally {
            fclose($stream);
        }

        if ($received !== $expectedSize) {
            throw new BoardProblem('unsafe_archive', 422, 'Archive entry "'.$name.'" length mismatch.');
        }

        return $buf;
    }

    private function inspectXml(string $xml, string $entry, int &$totalElements, int $maxXmlElements): void
    {
        if ($xml === '' || str_contains($xml, "\0") || !mb_check_encoding($xml, 'UTF-8')) {
            throw new BoardProblem('unsafe_archive', 422, 'Malformed XML encoding in "'.$entry.'".');
        }

        $prevInternal = libxml_use_internal_errors(true);
        libxml_clear_errors();
        $reader = null;
        try {
            $reader = XMLReader::fromString($xml, 'UTF-8', LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING);
            while ($reader->read()) {
                if (in_array($reader->nodeType, [XMLReader::DOC_TYPE, XMLReader::ENTITY, XMLReader::ENTITY_REF], true)) {
                    throw new BoardProblem('unsafe_archive', 422, 'DTD/XXE declarations are forbidden in "'.$entry.'".');
                }
                if ($reader->nodeType !== XMLReader::ELEMENT) {
                    continue;
                }
                $totalElements++;
                if ($totalElements > $maxXmlElements) {
                    throw new BoardProblem('limit_exceeded', 413, 'VSDX XML element budget exceeded.');
                }
                if ($reader->namespaceURI === self::XINCLUDE_NS) {
                    throw new BoardProblem('unsafe_archive', 422, 'XInclude is forbidden in "'.$entry.'".');
                }
                if ($reader->moveToFirstAttribute()) {
                    do {
                        if ($reader->namespaceURI === 'http://www.w3.org/2000/xmlns/' && $reader->value === self::XINCLUDE_NS) {
                            throw new BoardProblem('unsafe_archive', 422, 'XInclude namespace is forbidden in "'.$entry.'".');
                        }
                    } while ($reader->moveToNextAttribute());
                    $reader->moveToElement();
                }
            }
            $errors = libxml_get_errors();
            foreach ($errors as $error) {
                if ($error->level >= LIBXML_ERR_ERROR) {
                    throw new BoardProblem('unsafe_archive', 422, 'Malformed XML in "'.$entry.'".');
                }
            }
        } finally {
            $reader?->close();
            libxml_clear_errors();
            libxml_use_internal_errors($prevInternal);
        }
    }
}
