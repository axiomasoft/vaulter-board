<?php

declare(strict_types=1);

namespace Vaulter\Board\Tests\Fixtures;

use RuntimeException;
use ZipArchive;

final class VsdxFixtureBuilder
{
    /**
     * @param array<string, string> $entries
     */
    public static function buildZip(array $entries): string
    {
        $tmp = tempnam(sys_get_temp_dir(), 'vbd_fix_');
        if ($tmp === false) {
            throw new RuntimeException('Unable to create temp fixture file.');
        }

        try {
            $zip = new ZipArchive;
            if ($zip->open($tmp, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
                throw new RuntimeException('Unable to open temp fixture archive.');
            }
            foreach ($entries as $name => $content) {
                $zip->addFromString($name, $content);
            }
            $zip->close();
            $bytes = file_get_contents($tmp);
            if ($bytes === false) {
                throw new RuntimeException('Unable to read temp fixture archive.');
            }

            return $bytes;
        } finally {
            @unlink($tmp);
        }
    }

    public static function sampleVsdx(): string
    {
        return self::buildZip([
            '_rels/.rels' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                .'<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/document" Target="visio/document.xml"/>'
                .'</Relationships>',
            'visio/document.xml' => '<?xml version="1.0" encoding="UTF-8"?><VisioDocument/>',
            'visio/_rels/document.xml.rels' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                .'<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/pages" Target="pages/pages.xml"/>'
                .'<Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/masters" Target="masters/masters.xml"/>'
                .'</Relationships>',
            'visio/masters/masters.xml' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<Masters><Master ID="1" NameU="Process"/><Master ID="2" NameU="Decision"/><Master ID="99" NameU="VendorStencil"/></Masters>',
            'visio/pages/pages.xml' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<Pages xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                .'<Page ID="10" Name="Overview"><PageSheet><Cell N="PageWidth" V="11"/><Cell N="PageHeight" V="8.5"/></PageSheet><Rel r:id="rId1"/></Page>'
                .'<Page ID="20" Name="Details"><PageSheet><Cell N="PageWidth" V="11"/><Cell N="PageHeight" V="8.5"/></PageSheet><Rel r:id="rId2"/></Page>'
                .'</Pages>',
            'visio/pages/_rels/pages.xml.rels' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                .'<Relationship Id="rId1" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page1.xml"/>'
                .'<Relationship Id="rId2" Type="http://schemas.microsoft.com/visio/2010/relationships/page" Target="page2.xml"/>'
                .'</Relationships>',
            'visio/pages/page1.xml' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<PageContents><Shapes>'
                .'<Shape ID="1" NameU="StepA" Master="1"><Cell N="PinX" V="2"/><Cell N="PinY" V="6"/><Cell N="Width" V="2"/><Cell N="Height" V="1"/><Text>Approve</Text></Shape>'
                .'<Shape ID="2" NameU="Gate" Master="2"><Cell N="PinX" V="5"/><Cell N="PinY" V="6"/><Cell N="Width" V="1.5"/><Cell N="Height" V="1.5"/><Text>Valid?</Text></Shape>'
                .'<Shape ID="3" NameU="Conn1"><Cell N="BeginX" V="3"/><Cell N="BeginY" V="6"/><Cell N="EndX" V="4.25"/><Cell N="EndY" V="6"/><Text>yes</Text></Shape>'
                .'<Shape ID="4" NameU="Dangling"><Cell N="BeginX" V="5"/><Cell N="BeginY" V="5"/><Cell N="EndX" V="7"/><Cell N="EndY" V="5"/></Shape>'
                .'</Shapes><Connects>'
                .'<Connect FromSheet="3" FromCell="BeginX" ToSheet="1"/>'
                .'<Connect FromSheet="3" FromCell="EndX" ToSheet="2"/>'
                .'<Connect FromSheet="4" FromCell="BeginX" ToSheet="2"/>'
                .'<Connect FromSheet="4" FromCell="EndX" ToSheet="999"/>'
                .'</Connects></PageContents>',
            'visio/pages/page2.xml' => '<?xml version="1.0" encoding="UTF-8"?>'
                .'<PageContents><Shapes>'
                .'<Shape ID="10" Type="Group" NameU="Container">'
                .'<Cell N="PinX" V="4"/><Cell N="PinY" V="4"/><Cell N="Width" V="4"/><Cell N="Height" V="3"/>'
                .'<Text>Cluster</Text><Shapes>'
                .'<Shape ID="11" NameU="Mystery" Master="99"><Cell N="PinX" V="1"/><Cell N="PinY" V="1"/><Cell N="Width" V="1.5"/><Cell N="Height" V="1"/><Text>Custom</Text></Shape>'
                .'</Shapes></Shape></Shapes></PageContents>',
        ]);
    }
}
