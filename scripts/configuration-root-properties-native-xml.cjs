'use strict';

const assert = require('node:assert/strict');

function nonNamespaceAttributes(element) {
  return element.attributes.filter((attribute) => attribute.name !== 'xmlns' && !attribute.name.startsWith('xmlns:'));
}

function createNativeXmlSupport(dependencies) {
  const dom = dependencies.dom;
  const fs = dependencies.fs;
  const path = dependencies.path;
  const report = dependencies.report;
  const truncateLog = dependencies.truncateLog;
  const errorMessage = dependencies.errorMessage;
  const findManifestPath = dependencies.findManifestPath;
  const NAMESPACE = {
    mdClasses: 'http://v8.1c.ru/8.3/MDClasses',
    core: 'http://v8.1c.ru/8.1/data/core',
    readable: 'http://v8.1c.ru/8.3/xcf/readable',
    app: 'http://v8.1c.ru/8.2/managed-application/core',
    xsi: 'http://www.w3.org/2001/XMLSchema-instance',
  };

  const CFE_217_ROOT_FIELDS = new Set([
    'ObjectBelonging',
    'Name',
    'Synonym',
    'Comment',
    'ConfigurationExtensionPurpose',
    'KeepMappingToExtendedConfigurationObjectsByIDs',
    'NamePrefix',
    'ConfigurationExtensionCompatibilityMode',
    'DefaultRunMode',
    'UsePurposes',
    'ScriptVariant',
    'DefaultRoles',
    'Vendor',
    'Version',
    'DefaultLanguage',
    'BriefInformation',
    'DetailedInformation',
    'Copyright',
    'VendorInformationAddress',
    'ConfigurationInformationAddress',
    'InterfaceCompatibilityMode',
  ]);
  const CFE_217_LOCAL_STRING_FIELDS = new Set([
    'Synonym',
    'BriefInformation',
    'DetailedInformation',
    'Copyright',
    'VendorInformationAddress',
    'ConfigurationInformationAddress',
  ]);
  const CFE_217_SCALAR_FIELDS = new Set([
    'ObjectBelonging',
    'Name',
    'Comment',
    'ConfigurationExtensionPurpose',
    'KeepMappingToExtendedConfigurationObjectsByIDs',
    'NamePrefix',
    'ConfigurationExtensionCompatibilityMode',
    'DefaultRunMode',
    'ScriptVariant',
    'Vendor',
    'Version',
    'DefaultLanguage',
    'InterfaceCompatibilityMode',
  ]);
  const ROOT_FIELD_LABELS = {
    Comment: 'Комментарий',
    Vendor: 'Поставщик',
    Version: 'Версия',
    Synonym: 'Синоним',
    ScriptVariant: 'Вариант языка',
    DefaultRoles: 'Основные роли',
    UsePurposes: 'Назначения',
  };


  function attr(element, name) {
    const attributes = element.attributes.filter((entry) => entry.name === name);
    assert.ok(attributes.length <= 1, 'Duplicate XML attribute: ' + name);
    return attributes[0];
  }

  function setAttr(element, name, value) {
    const existing = attr(element, name);
    if (existing) {
      existing.value = value;
      return;
    }
    const separator = name.indexOf(':');
    element.attributes.push({
      name,
      localName: separator < 0 ? name : name.slice(separator + 1),
      value,
      quote: '"',
    });
  }

  function namespaceUri(element, prefix) {
    let current = element;
    while (current) {
      const bindingName = prefix ? 'xmlns:' + prefix : 'xmlns';
      const binding = attr(current, bindingName);
      if (binding) {
        return binding.value;
      }
      current = current.parent;
    }
    return undefined;
  }

  function prefixForNamespace(element, namespace, preferred) {
    if (namespaceUri(element, '') === namespace && preferred === '') {
      return '';
    }
    let current = element;
    while (current) {
      for (const attribute of current.attributes) {
        if (!attribute.name.startsWith('xmlns:') || attribute.value !== namespace) {
          continue;
        }
        const candidate = attribute.name.slice('xmlns:'.length);
        if (!preferred || candidate === preferred) {
          return candidate;
        }
      }
      current = current.parent;
    }
    throw new Error('Required XML namespace is not declared: ' + namespace);
  }

  function elementName(prefix, localName) {
    return prefix ? prefix + ':' + localName : localName;
  }

  function makeElement(name, children = [], attributes = []) {
    const separator = name.indexOf(':');
    const element = {
      kind: 'element',
      name,
      localName: separator < 0 ? name : name.slice(separator + 1),
      attributes,
      children: [],
    };
    setChildren(element, children);
    return element;
  }

  function setChildren(element, children) {
    element.children = children;
    for (const child of children) {
      if (child.kind === 'element') {
        child.parent = element;
      }
    }
  }

  function textNode(value) {
    return { kind: 'text', text: value };
  }

  function elementChildren(parent) {
    return dom.elementChildren(parent);
  }

  function directChildren(parent, localName) {
    return elementChildren(parent).filter((child) => child.localName === localName);
  }

  function exactlyOneDirect(parent, localName, label) {
    const matches = directChildren(parent, localName);
    assert.equal(matches.length, 1, label + ' must contain exactly one direct ' + localName + ' element.');
    return matches[0];
  }

  function atMostOneDirect(parent, localName, label) {
    const matches = directChildren(parent, localName);
    assert.ok(matches.length <= 1, label + ' contains duplicate direct ' + localName + ' elements.');
    return matches[0];
  }

  function getAttribute(element, name) {
    return attr(element, name)?.value;
  }

  function directText(parent, localName, label) {
    const element = exactlyOneDirect(parent, localName, label);
    assert.equal(elementChildren(element).length, 0, label + '.' + localName + ' must be scalar text.');
    return dom.textContent(element);
  }

  function rootDescriptor(xml, label) {
    const document = dom.parseXmlDocument(xml);
    assert.equal(document.root.localName, 'MetaDataObject', label + ' must use a MetaDataObject wrapper.');
    assert.equal(namespaceUri(document.root, document.root.name.includes(':') ? document.root.name.split(':')[0] : ''),
      NAMESPACE.mdClasses, label + ' MetaDataObject has the wrong namespace.');
    const rootConfigurations = directChildren(document.root, 'Configuration');
    assert.equal(rootConfigurations.length, 1, label + ' must contain one direct Configuration root.');
    const configuration = rootConfigurations[0];
    assert.equal(namespaceUri(configuration, configuration.name.includes(':') ? configuration.name.split(':')[0] : ''),
      NAMESPACE.mdClasses, label + ' Configuration has the wrong namespace.');
    const properties = exactlyOneDirect(configuration, 'Properties', label + ' Configuration');
    const fields = elementChildren(properties);
    const names = fields.map((field) => field.localName);
    assert.equal(new Set(names).size, names.length, label + ' has duplicate direct root properties.');
    const identity = {
      uuid: getAttribute(configuration, 'uuid') || null,
      name: directText(properties, 'Name', label + ' Properties'),
      objectBelonging: atMostOneDirect(properties, 'ObjectBelonging', label + ' Properties')
        ? dom.textContent(atMostOneDirect(properties, 'ObjectBelonging', label + ' Properties'))
        : null,
      formatVersion: getAttribute(document.root, 'version') || null,
    };
    assert.ok(identity.uuid, label + ' root UUID is absent.');
    return { document, configuration, properties, identity };
  }

  function dumpInfoFingerprint(xml, allowedNames, label, options = {}) {
    const configVersionNames = options.configVersionNames || allowedNames;
    const document = dom.parseXmlDocument(xml);
    const entries = [];
    const visit = (element) => {
      if (element.localName === 'Metadata') {entries.push(element);}
      for (const child of elementChildren(element)) {visit(child);}
    };
    visit(document.root);
    const byName = new Map();
    for (const entry of entries) {
      const name = getAttribute(entry, 'name');
      assert.ok(name, label + ' Metadata entry has no name.');
      assert.ok(!byName.has(name), label + ' has duplicate Metadata name ' + name + '.');
      byName.set(name, entry);
    }
    for (const name of allowedNames) {
      const entry = byName.get(name);
      assert.ok(entry, label + ' is missing captured Metadata entry ' + name + '.');
      if (configVersionNames.has(name)) {
        assert.ok(attr(entry, 'configVersion'), label + ' captured Metadata entry has no configVersion: ' + name);
      }
    }
    const fingerprint = canonicalXmlNode(document.root);
    const normalize = (node) => {
      if (node.kind !== 'element') {return;}
      const name = node.attributes.find((entry) => entry[0] === 'name')?.[1];
      if (configVersionNames.has(name)) {
        for (const attribute of node.attributes) {
          if (attribute[0] === 'configVersion') {attribute[1] = '<allowed-root-configVersion>';
          }
        }
      }
      for (const child of node.children) {normalize(child);}
    };
    normalize(fingerprint);
    return { fingerprint, rootConfigVersions: [...configVersionNames].map((name) => ({ name, value: attr(byName.get(name), 'configVersion').value })) };
  }

  function canonicalXmlNode(node, options = {}) {
    if (node.kind !== 'element') {
      if (node.kind === 'text' || node.kind === 'cdata') {
        return { kind: node.kind, text: node.text };
      }
      if (node.kind === 'comment' || node.kind === 'processingInstruction') {
        return { kind: node.kind, text: node.text };
      }
      throw new Error('Unsupported XML node kind: ' + node.kind);
    }
    const ignoredRootVersion = options.ignoreRootVersion === true && node === options.documentRoot;
    return {
      kind: 'element',
      name: node.name,
      attributes: node.attributes
        .filter((entry) => !(ignoredRootVersion && entry.name === 'version'))
        .map((entry) => [entry.name, entry.value]),
      children: node.children.map((child) => canonicalXmlNode(child, options)),
    };
  }

  function setScalar(properties, fieldName, value, label) {
    const field = exactlyOneDirect(properties, fieldName, label + ' Properties');
    setChildren(field, [textNode(value)]);
  }

  function readLocalString(field, label) {
    const prefix = prefixForNamespace(field, NAMESPACE.core);
    const output = new Map();
    for (const item of elementChildren(field)) {
      assert.equal(item.localName, 'item', label + ' contains an unexpected LocalString child.');
      assert.equal(namespaceUri(item, item.name.includes(':') ? item.name.split(':')[0] : ''), NAMESPACE.core,
        label + ' item has the wrong namespace.');
      const language = exactlyOneDirect(item, 'lang', label + ' item');
      const content = exactlyOneDirect(item, 'content', label + ' item');
      assert.equal(elementChildren(item).length, 2, label + ' item has an unknown nested element.');
      assert.equal(nonNamespaceAttributes(item).length, 0, label + ' item has an undocumented attribute.');
      assert.equal(namespaceUri(language, prefix), NAMESPACE.core, label + ' language has the wrong namespace.');
      assert.equal(namespaceUri(content, prefix), NAMESPACE.core, label + ' content has the wrong namespace.');
      assert.equal(elementChildren(language).length, 0, label + ' language must be scalar.');
      assert.equal(elementChildren(content).length, 0, label + ' content must be scalar.');
      const code = dom.textContent(language);
      assert.ok(code, label + ' contains an empty language code.');
      assert.ok(!output.has(code), label + ' contains duplicate language code ' + code + '.');
      output.set(code, dom.textContent(content));
    }
    return output;
  }

  function setLocalString(properties, fieldName, values, label) {
    const field = exactlyOneDirect(properties, fieldName, label + ' Properties');
    const prefix = prefixForNamespace(field, NAMESPACE.core, 'v8');
    const rows = [];
    for (const [language, content] of Object.entries(values)) {
      const lang = makeElement(elementName(prefix, 'lang'), [textNode(language)]);
      const value = makeElement(elementName(prefix, 'content'), [textNode(content)]);
      rows.push(makeElement(elementName(prefix, 'item'), [lang, value]));
    }
    setChildren(field, rows);
  }

  function makeXsiTypeAttribute(element, value) {
    const prefix = prefixForNamespace(element, NAMESPACE.xsi, 'xsi');
    return {
      name: elementName(prefix, 'type'),
      localName: 'type',
      value,
      quote: '"',
    };
  }

  function setDefaultRoles(properties, values, label) {
    const field = exactlyOneDirect(properties, 'DefaultRoles', label + ' Properties');
    const readablePrefix = prefixForNamespace(field, NAMESPACE.readable, 'xr');
    const rows = values.map((qualifiedName) => {
      const item = makeElement(elementName(readablePrefix, 'Item'), [textNode(qualifiedName)]);
      item.parent = field;
      item.attributes.push(makeXsiTypeAttribute(item, elementName(readablePrefix, 'MDObjectRef')));
      return item;
    });
    setChildren(field, rows);
  }

  function setUsePurposes(properties, values, label) {
    const field = exactlyOneDirect(properties, 'UsePurposes', label + ' Properties');
    const corePrefix = prefixForNamespace(field, NAMESPACE.core, 'v8');
    const appPrefix = prefixForNamespace(field, NAMESPACE.app, 'app');
    const rows = values.map((value) => {
      const element = makeElement(elementName(corePrefix, 'Value'), [textNode(value)]);
      element.parent = field;
      element.attributes.push(makeXsiTypeAttribute(element, elementName(appPrefix, 'ApplicationUsePurpose')));
      return element;
    });
    setChildren(field, rows);
  }

  function readDefaultRoles(properties, label) {
    const field = exactlyOneDirect(properties, 'DefaultRoles', label + ' Properties');
    const readablePrefix = prefixForNamespace(field, NAMESPACE.readable, 'xr');
    return elementChildren(field).map((item) => {
      assert.equal(item.localName, 'Item', label + ' DefaultRoles has an unexpected item shape.');
      assert.equal(namespaceUri(item, readablePrefix), NAMESPACE.readable, label + ' DefaultRoles item namespace changed.');
      const type = getAttribute(item, 'xsi:type');
      assert.equal(type, elementName(readablePrefix, 'MDObjectRef'), label + ' DefaultRoles item type changed.');
      assert.equal(elementChildren(item).length, 0, label + ' DefaultRoles item must contain only a qualified reference.');
      assert.equal(nonNamespaceAttributes(item).length, 1, label + ' DefaultRoles item has an undocumented attribute.');
      return dom.textContent(item);
    });
  }

  function readUsePurposes(properties, label) {
    const field = exactlyOneDirect(properties, 'UsePurposes', label + ' Properties');
    const corePrefix = prefixForNamespace(field, NAMESPACE.core, 'v8');
    const appPrefix = prefixForNamespace(field, NAMESPACE.app, 'app');
    return elementChildren(field).map((value) => {
      assert.equal(value.localName, 'Value', label + ' UsePurposes has an unexpected item shape.');
      assert.equal(namespaceUri(value, corePrefix), NAMESPACE.core, label + ' UsePurposes item namespace changed.');
      assert.equal(getAttribute(value, 'xsi:type'), elementName(appPrefix, 'ApplicationUsePurpose'),
        label + ' UsePurposes item type changed.');
      assert.equal(nonNamespaceAttributes(value).length, 1, label + ' UsePurposes item has an undocumented attribute.');
      return dom.textContent(value);
    });
  }

  function validateCfe217Root(xml, label) {
    const descriptor = rootDescriptor(xml, label);
    const fieldNames = elementChildren(descriptor.properties).map((field) => field.localName);
    const unknown = fieldNames.filter((name) => !CFE_217_ROOT_FIELDS.has(name));
    if (unknown.length > 0) {
      throw new Error(label + ' has root fields not documented for CFE 2.17: ' + unknown.join(', '));
    }

    for (const field of elementChildren(descriptor.properties)) {
      const fieldLabel = label + ' Properties.' + field.localName;
      const fieldPrefix = field.name.includes(':') ? field.name.split(':')[0] : '';
      assert.equal(namespaceUri(field, fieldPrefix), NAMESPACE.mdClasses,
        fieldLabel + ' is not in the documented metadata namespace.');
      if (CFE_217_LOCAL_STRING_FIELDS.has(field.localName)) {
        readLocalString(field, fieldLabel);
        continue;
      }
      if (field.localName === 'DefaultRoles') {
        readDefaultRoles(descriptor.properties, label);
        continue;
      }
      if (field.localName === 'UsePurposes') {
        throw new Error(fieldLabel + ' is documented only as an enum list; its CFE 2.17 item serialization is not established.');
      }
      if (CFE_217_SCALAR_FIELDS.has(field.localName)) {
        assert.equal(elementChildren(field).length, 0, fieldLabel + ' has an undocumented structured shape.');
        const value = dom.textContent(field);
        if (field.localName === 'KeepMappingToExtendedConfigurationObjectsByIDs') {
          assert.ok(value === 'true' || value === 'false', fieldLabel + ' must be true or false.');
        } else if (field.localName === 'DefaultLanguage') {
          assert.match(value, /^Language\.[^.\s]+$/u, fieldLabel + ' must contain a qualified Language reference.');
        } else if (field.localName === 'ConfigurationExtensionPurpose') {
          assert.ok(['Patch', 'Customization', 'AddOn'].includes(value), fieldLabel + ' has an undocumented value.');
        } else if (field.localName === 'ScriptVariant') {
          assert.ok(['Russian', 'English'].includes(value), fieldLabel + ' has an undocumented value.');
        } else if (field.localName === 'DefaultRunMode') {
          assert.equal(value, 'ManagedApplication', fieldLabel + ' has an undocumented value.');
        }
        continue;
      }
      throw new Error(label + ' has a root field with no CFE 2.17 shape rule: ' + field.localName);
    }
    assert.equal(descriptor.identity.objectBelonging, 'Adopted', label + ' ObjectBelonging is not Adopted.');
    return descriptor;
  }

  function prepareCfe217Fork(rootPath, originalVersion, label) {
    const configPath = path.join(rootPath, 'Configuration.xml');
    const sourceXml = fs.readFileSync(configPath, 'utf8');
    let original;
    try {
      original = validateCfe217Root(sourceXml, label + ' original export');
    } catch (error) {
      report.cfe217Candidate = {
        status: 'blocked-spec-review-required',
        validationError: truncateLog(errorMessage(error)),
        rootPath,
      };
      error.blocked = true;
      throw error;
    }
    assert.ok(originalVersion === '2.20' || originalVersion === '2.17',
      'Unexpected live CFE format ' + originalVersion + '; accepted candidate preparation is defined only from 2.20 or 2.17.');
    assert.equal(original.identity.formatVersion, originalVersion, label + ' format version changed during preparation.');
    if (originalVersion === '2.20') {
      setAttr(original.document.root, 'version', '2.17');
    }
    const candidateXml = dom.serializeXmlDocument(original.document);
    const candidate = validateCfe217Root(candidateXml, label + ' CFE 2.17 candidate');
    assert.equal(candidate.identity.formatVersion, '2.17', label + ' candidate wrapper is not version 2.17.');
    assert.deepEqual(
      canonicalXmlNode(original.document.root, { ignoreRootVersion: true, documentRoot: original.document.root }),
      canonicalXmlNode(candidate.document.root, { ignoreRootVersion: true, documentRoot: candidate.document.root }),
      label + ' candidate changed semantic content beyond the wrapper format version.'
    );
    fs.writeFileSync(configPath, candidateXml, 'utf8');
    report.cfe217Candidate = {
      status: 'candidate-2.17-unproven',
      sourceFormatVersion: originalVersion,
      candidateFormatVersion: '2.17',
      rootName: candidate.identity.name,
      rootUuid: candidate.identity.uuid,
      objectBelonging: candidate.identity.objectBelonging,
      retainedConfigurationExtensionCompatibilityMode:
        directText(candidate.properties, 'ConfigurationExtensionCompatibilityMode', label + ' Properties'),
      changedOnlyMetaDataObjectVersion: true,
      documentedFieldNames: elementChildren(candidate.properties).map((field) => field.localName),
      nativeProof: 'pending-import-check-apply',
    };
  }

  function seedCfFork(targetRoot, sourceRoot) {
    const target = rootDescriptor(fs.readFileSync(path.join(targetRoot, 'Configuration.xml'), 'utf8'), 'CF target seed');
    const source = rootDescriptor(fs.readFileSync(path.join(sourceRoot, 'Configuration.xml'), 'utf8'), 'CF source seed');
    assert.equal(target.identity.formatVersion, source.identity.formatVersion, 'CF test pair must use one same format version.');
    assert.ok(['2.17', '2.18', '2.19', '2.20', '2.21'].includes(target.identity.formatVersion),
      'CF native root-property pair is outside the reviewed format window.');
    assert.deepEqual(target.identity, source.identity, 'CF target and source roots must begin with the same identity.');
    const targetRoles = readDefaultRoles(target.properties, 'CF target seed');
    assert.equal(targetRoles.length, 0, 'Expected the current owned CF baseline DefaultRoles list to be empty.');
    const roleFile = findManifestPath(targetRoot, 'Roles/РольИзРасширения.xml');
    assert.ok(roleFile, 'Current exported CF is missing the required base Role.РольИзРасширения descriptor.');
    readUsePurposes(target.properties, 'CF target seed');
    readUsePurposes(source.properties, 'CF source seed');

    const cfValues = {
      CommentTarget: '  cf target comment  ',
      CommentSource: '  cf source & <root>  ',
      VendorTarget: 'NativeTarget',
      VendorSource: 'NativeSource',
      VersionTarget: '1.0.0',
      VersionSource: '2.0.0',
      SynonymTarget: '  cf target ru  ',
      SynonymTargetOnlyEn: '  keep target en & <tag>  ',
      SynonymSource: '  cf source ru & <root>  ',
      ScriptVariantTarget: 'Russian',
      ScriptVariantSource: 'English',
      DefaultRoleSource: 'Role.РольИзРасширения',
      UsePurposesTargetOnly: 'PlatformApplication',
      UsePurposesSourceOnly: 'MobilePlatformApplication',
    };
    seedCommonValues(target.properties, cfValues, 'CF target seed', 'Target');
    seedCommonValues(source.properties, cfValues, 'CF source seed', 'Source');
    setDefaultRoles(target.properties, [], 'CF target seed');
    setDefaultRoles(source.properties, [cfValues.DefaultRoleSource], 'CF source seed');
    setUsePurposes(target.properties, [cfValues.UsePurposesTargetOnly], 'CF target seed');
    setUsePurposes(source.properties, [cfValues.UsePurposesTargetOnly, cfValues.UsePurposesSourceOnly], 'CF source seed');
    fs.writeFileSync(path.join(targetRoot, 'Configuration.xml'), dom.serializeXmlDocument(target.document), 'utf8');
    fs.writeFileSync(path.join(sourceRoot, 'Configuration.xml'), dom.serializeXmlDocument(source.document), 'utf8');
    return {
      fields: cfValues,
      expected: {
        Comment: cfValues.CommentSource,
        Vendor: cfValues.VendorSource,
        Version: cfValues.VersionSource,
        ScriptVariant: cfValues.ScriptVariantSource,
        Synonym: { ru: cfValues.SynonymSource, en: cfValues.SynonymTargetOnlyEn },
        DefaultRoles: [cfValues.DefaultRoleSource],
        UsePurposes: [cfValues.UsePurposesTargetOnly, cfValues.UsePurposesSourceOnly],
      },
    };
  }

  function seedCfeFork(targetRoot, sourceRoot) {
    const target = rootDescriptor(fs.readFileSync(path.join(targetRoot, 'Configuration.xml'), 'utf8'), 'CFE target seed');
    const source = rootDescriptor(fs.readFileSync(path.join(sourceRoot, 'Configuration.xml'), 'utf8'), 'CFE source seed');
    assert.equal(target.identity.formatVersion, '2.17', 'CFE target pair must use the prepared 2.17 root wrapper.');
    assert.equal(source.identity.formatVersion, '2.17', 'CFE source pair must use the prepared 2.17 root wrapper.');
    assert.deepEqual(target.identity, source.identity, 'CFE target and source roots must begin with the same identity.');
    validateCfe217Root(fs.readFileSync(path.join(targetRoot, 'Configuration.xml'), 'utf8'), 'CFE target seeded input');
    validateCfe217Root(fs.readFileSync(path.join(sourceRoot, 'Configuration.xml'), 'utf8'), 'CFE source seeded input');
    const cfeValues = {
      CommentTarget: '  cfe target comment  ',
      CommentSource: '  cfe source & <root>  ',
      VendorTarget: 'NativeCfeTarget',
      VendorSource: 'NativeCfeSource',
      VersionTarget: '1.0.0',
      VersionSource: '2.0.0',
      SynonymTarget: '  cfe target ru  ',
      SynonymTargetOnlyEn: '  keep cfe en & <tag>  ',
      SynonymSource: '  cfe source ru & <root>  ',
      ScriptVariantTarget: 'Russian',
      ScriptVariantSource: 'English',
    };
    seedCommonValues(target.properties, cfeValues, 'CFE target seed', 'Target');
    seedCommonValues(source.properties, cfeValues, 'CFE source seed', 'Source');
    fs.writeFileSync(path.join(targetRoot, 'Configuration.xml'), dom.serializeXmlDocument(target.document), 'utf8');
    fs.writeFileSync(path.join(sourceRoot, 'Configuration.xml'), dom.serializeXmlDocument(source.document), 'utf8');
    return {
      fields: cfeValues,
      expected: {
        Comment: cfeValues.CommentSource,
        Vendor: cfeValues.VendorSource,
        Version: cfeValues.VersionSource,
        ScriptVariant: cfeValues.ScriptVariantSource,
        Synonym: { ru: cfeValues.SynonymSource, en: cfeValues.SynonymTargetOnlyEn },
      },
    };
  }

  function seedCommonValues(properties, values, label, side) {
    const target = side === 'Target';
    setScalar(properties, 'Comment', target ? values.CommentTarget : values.CommentSource, label);
    setScalar(properties, 'Vendor', target ? values.VendorTarget : values.VendorSource, label);
    setScalar(properties, 'Version', target ? values.VersionTarget : values.VersionSource, label);
    setScalar(properties, 'ScriptVariant', target ? values.ScriptVariantTarget : values.ScriptVariantSource, label);
    setLocalString(properties, 'Synonym', target
      ? { ru: values.SynonymTarget, en: values.SynonymTargetOnlyEn }
      : { ru: values.SynonymSource }, label);
  }


  function mapRootProperties(descriptor, label) {
    const output = new Map();
    for (const field of elementChildren(descriptor.properties)) {
      assert.ok(!output.has(field.localName), label + ' has duplicate root field ' + field.localName + '.');
      output.set(field.localName, field);
    }
    return output;
  }

  function rootIdentitySnapshot(descriptor) {
    return {
      uuid: descriptor.identity.uuid,
      name: descriptor.identity.name,
      objectBelonging: descriptor.identity.objectBelonging,
      formatVersion: descriptor.identity.formatVersion,
      internalInfo: canonicalXmlNode(exactlyOneDirect(descriptor.configuration, 'InternalInfo', 'Configuration')),
      childObjects: canonicalXmlNode(exactlyOneDirect(descriptor.configuration, 'ChildObjects', 'Configuration')),
    };
  }

  function assertTargetRootPreserved(beforeXml, afterXml, selectedFields, expectedFormat, label) {
    const before = rootDescriptor(beforeXml, label + ' target before');
    const after = rootDescriptor(afterXml, label + ' target after');
    const beforeIdentity = rootIdentitySnapshot(before);
    const afterIdentity = rootIdentitySnapshot(after);
    assert.deepEqual(afterIdentity, beforeIdentity, label + ' changed target root identity or non-property children.');
    assert.equal(after.identity.formatVersion, expectedFormat, label + ' changed the target root format wrapper.');
    const beforeProperties = mapRootProperties(before, label + ' target before');
    const afterProperties = mapRootProperties(after, label + ' target after');
    assert.deepEqual([...afterProperties.keys()], [...beforeProperties.keys()],
      label + ' changed root property presence or order.');
    const selected = new Set(selectedFields);
    for (const [fieldName, beforeField] of beforeProperties) {
      if (selected.has(fieldName)) {
        continue;
      }
      assert.deepEqual(canonicalXmlNode(afterProperties.get(fieldName)), canonicalXmlNode(beforeField),
        label + ' changed unselected/read-only root field ' + fieldName + '.');
    }
  }

  function assertNativeRootPropertiesPreserved(publicOutputXml, nativeOutputXml, selectedFields, label) {
    const before = rootDescriptor(publicOutputXml, label + ' public output');
    const after = rootDescriptor(nativeOutputXml, label + ' native re-export');
    assert.equal(after.identity.uuid, before.identity.uuid, label + ' native import changed the target root UUID.');
    assert.equal(after.identity.name, before.identity.name, label + ' native import changed the target root name.');
    assert.equal(after.identity.objectBelonging, before.identity.objectBelonging,
      label + ' native import changed ObjectBelonging.');
    const beforeProperties = mapRootProperties(before, label + ' public output');
    const afterProperties = mapRootProperties(after, label + ' native re-export');
    assert.deepEqual([...afterProperties.keys()], [...beforeProperties.keys()],
      label + ' native import changed root-property presence or order.');
    const selected = new Set(selectedFields);
    for (const [fieldName, beforeField] of beforeProperties) {
      if (selected.has(fieldName)) {
        continue;
      }
      assert.deepEqual(canonicalXmlNode(afterProperties.get(fieldName)), canonicalXmlNode(beforeField),
        label + ' native import changed unselected/read-only root field ' + fieldName + '.');
    }
  }



  return {
    NAMESPACE,
    ROOT_FIELD_LABELS,
    attr,
    setAttr,
    namespaceUri,
    prefixForNamespace,
    elementName,
    makeElement,
    setChildren,
    textNode,
    elementChildren,
    directChildren,
    exactlyOneDirect,
    atMostOneDirect,
    getAttribute,
    directText,
    rootDescriptor,
    dumpInfoFingerprint,
    canonicalXmlNode,
    setScalar,
    readLocalString,
    setLocalString,
    makeXsiTypeAttribute,
    setDefaultRoles,
    setUsePurposes,
    readDefaultRoles,
    readUsePurposes,
    nonNamespaceAttributes,
    validateCfe217Root,
    prepareCfe217Fork,
    seedCfFork,
    seedCfeFork,
    seedCommonValues,
    mapRootProperties,
    rootIdentitySnapshot,
    assertTargetRootPreserved,
    assertNativeRootPropertiesPreserved,
  };
}

module.exports = { createNativeXmlSupport };
