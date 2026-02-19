(function(){
  var g = (typeof globalThis !== 'undefined') ? globalThis : this;
  if (!g.meriyah || (typeof g.meriyah.parse !== 'function' && typeof g.meriyah.parseScript !== 'function')) {
    throw new Error('youtubejs.extractor requires meriyah to be loaded first');
  }

  var parseScript = (g.meriyah && typeof g.meriyah.parseScript === 'function')
    ? g.meriyah.parseScript
    : function(code, opts){ return g.meriyah.parse(code, Object.assign({ module: false }, opts || {})); };

  var WALK_STOP = Symbol('WALK_STOP');

  var jsBuiltIns = new Set([
    'AbortController','AbortSignal','Array','ArrayBuffer','AsyncContext','Atomics','AudioContext','BigInt','BigInt64Array','BigUint64Array',
    'Blob','Boolean','BroadcastChannel','Buffer','CanvasRenderingContext2D','clearImmediate','clearInterval','clearTimeout','confirm',
    'console','Crypto','CustomEvent','DataView','Date','decodeURI','decodeURIComponent','document','Element','encodeURI',
    'encodeURIComponent','Error','escape','eval','Event','EventTarget','fetch','File','FileReader','Float32Array','Float64Array',
    'FormData','function','global','globalThis','hasOwnProperty','Headers','History','HTMLElement','HTMLCollection','IDBKeyRange',
    'Infinity','Int16Array','Int32Array','Int8Array','Intl','IntersectionObserver','isFinite','isNaN','isPrototypeOf','JSON',
    'location','log','Map','Math','MediaRecorder','MediaSource','MediaStream','MemberExpression','MutationObserver','NaN',
    'navigator','Node','NodeList','Number','Object','OfflineAudioContext','parse','parseFloat','parseInt','Performance',
    'process','Promise','prompt','prototype','Proxy','ReadableStream','Reflect','RegExp','requestAnimationFrame','requestIdleCallback',
    'Request','Response','ResizeObserver','Screen','setImmediate','setInterval','setTimeout','SharedArrayBuffer','SharedWorker',
    'SourceBuffer','split','String','stringify','structuredClone','SubtleCrypto','Symbol','TextDecoder','TextEncoder','this',
    'toString','TransformStream','Uint16Array','Uint32Array','Uint8Array','Uint8ClampedArray','undefined','unescape','URL',
    'URLSearchParams','valueOf','WeakMap','WeakSet','WebAssembly','WebGLRenderingContext','window','Worker','WritableStream',
    'XMLHttpRequest','alert','arguments','atob','btoa','cancelAnimationFrame','cancelIdleCallback','queueMicrotask'
  ]);

  var indent = '  ';

  function walkAst(root, visitor){
    if (!root || typeof root !== 'object') return;
    var stack = [ { node: root, parent: null, exit: false } ];
    var ancestors = [];
    var enter = typeof visitor === 'function' ? visitor : (visitor.enter || null);
    var leave = typeof visitor === 'function' ? null : (visitor.leave || null);
    var shouldStop = false;
    while (!shouldStop && stack.length > 0) {
      var frame = stack.pop();
      var node = frame.node, parent = frame.parent, exit = frame.exit;
      if (exit) {
        ancestors.pop();
        if (leave && leave(node, parent, ancestors) === WALK_STOP) shouldStop = true;
        continue;
      }
      if (!node || typeof node.type !== 'string') continue;
      var result = enter ? enter(node, parent, ancestors) : undefined;
      if (result === WALK_STOP) { shouldStop = true; continue; }
      if (result === true) continue;
      stack.push({ node: node, parent: parent, exit: true });
      ancestors.push(node);
      for (var key in node) {
        if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
        if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
        var value = node[key];
        if (!value) continue;
        if (Array.isArray(value)) {
          for (var i = value.length - 1; i >= 0; i--) {
            var item = value[i];
            if (item && typeof item.type === 'string') {
              stack.push({ node: item, parent: node, exit: false });
            }
          }
        } else if (typeof value === 'object' && typeof value.type === 'string') {
          stack.push({ node: value, parent: node, exit: false });
        }
      }
    }
  }

  function getNodeSourceRange(node){
    if (!node) return null;
    if (Array.isArray(node.range)) return node.range;
    if (typeof node.start === 'number' && typeof node.end === 'number') return [ node.start, node.end ];
    return null;
  }

  function extractNodeSource(node, source){
    var range = getNodeSourceRange(node);
    return range ? source.slice(range[0], range[1]) : null;
  }

  function memberToString(memberExpression, source){
    if (!memberExpression || memberExpression.type !== 'MemberExpression') return null;
    var segments = [];
    var cur = memberExpression;
    while (cur && cur.type === 'MemberExpression') {
      var member = cur;
      var prop = member.property; if (!prop) return null;
      if (member.computed) {
        var propSource = extractNodeSource(prop, source);
        if (!propSource) return null;
        segments.unshift('[' + propSource.trim() + ']');
      } else {
        if (prop.type !== 'Identifier') return null;
        segments.unshift('.' + prop.name);
      }
      cur = member.object;
    }
    var base = null;
    if (cur && cur.type === 'Identifier') base = cur.name;
    else if (cur && cur.type === 'ThisExpression') base = 'this';
    return base ? base + segments.join('') : null;
  }

  function memberBaseName(memberExpression, source){
    var target = memberExpression.object;
    while (target && target.type === 'MemberExpression') {
      var parentName = memberToString(target, source);
      if (parentName) return parentName;
      target = target.object;
    }
    if (target && target.type === 'Identifier') return target.name;
    if (target && target.type === 'ThisExpression') return 'this';
    return null;
  }

  function generateWrapper(functionName, targetFunction, args){
    return [
      indent + 'function ' + functionName + '(input) {',
      indent + indent + 'return ' + targetFunction + '(' + args + ');',
      indent + '}'
    ].join('\n');
  }

  function parseFunctionArguments(analyzer, args){
    var params = [];
    for (var i=0; i<args.length; i++) {
      var arg = args[i];
      if (arg.type === 'Identifier' && analyzer.declaredVariables.has(arg.name)) {
        params.push(arg.name);
      } else if (arg.type === 'Literal' && (typeof arg.value === 'string' || typeof arg.value === 'number')) {
        params.push(JSON.stringify(arg.value));
      } else if (params.indexOf('input') === -1) {
        params.push('input');
      }
    }
    return params.join(', ');
  }

  function createWrapperFunction(analyzer, name, node){
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && analyzer.declaredVariables.has(node.callee.name)) {
      return generateWrapper(name, node.callee.name, parseFunctionArguments(analyzer, node.arguments));
    } else if (node.type === 'VariableDeclarator' && node.init && node.init.type === 'FunctionExpression' && node.id.type === 'Identifier') {
      return generateWrapper(name, node.id.name, parseFunctionArguments(analyzer, node.init.params));
    }
  }

  function JsAnalyzer(code, options){
    if (!(this instanceof JsAnalyzer)) return new JsAnalyzer(code, options);
    this.source = code;
    var extractionConfigs = options && options.extractions ? (Array.isArray(options.extractions) ? options.extractions : [ options.extractions ]) : [];
    this.extractionStates = extractionConfigs.map(function(config){
      return { config: Object.assign({ collectDependencies: true, stopWhenReady: true }, config), dependencies: new Set(), dependents: new Set(), ready: false };
    });
    this.hasExtractions = this.extractionStates.length > 0;
    this.programAst = parseScript(code, { ranges: true, loc: false, module: false });
    this.dependentsTracker = new Map();
    this.declaredVariables = new Map();
    this.iifeParamName = null;
    this.analyzeAst();
  }

  JsAnalyzer.prototype.getExtractedMatches = function(){
    return this.extractionStates.filter(function(state){ return !!state.node; });
  };

  JsAnalyzer.prototype.getSource = function(){ return this.source; };

  JsAnalyzer.prototype.analyzeAst = function(){
    var iifeBody;
    for (var i=0; i<this.programAst.body.length; i++) {
      var statement = this.programAst.body[i];
      if (statement.type === 'ExpressionStatement' && statement.expression.type === 'CallExpression') {
        var callExpr = statement.expression;
        if (callExpr.callee.type === 'FunctionExpression') {
          var funcExpr = callExpr.callee;
          var firstParam = funcExpr.params.length > 0 ? funcExpr.params[0] : null;
          if (!this.iifeParamName && firstParam && firstParam.type === 'Identifier') this.iifeParamName = firstParam.name;
          if (funcExpr.body && funcExpr.body.type === 'BlockStatement') { iifeBody = funcExpr.body; break; }
        }
      }
    }
    if (!iifeBody) return;
    for (var j=0; j<iifeBody.body.length; j++) {
      var currentNode = iifeBody.body[j];
      switch (currentNode.type) {
        case 'ExpressionStatement': {
          var assignment = currentNode.expression;
          if (assignment.type !== 'AssignmentExpression') break;
          var left = assignment.left; var right = assignment.right;
          if (left.type === 'Identifier') {
            var existingVariable = this.declaredVariables.get(left.name);
            if (!existingVariable) break;
            existingVariable.node.init = right;
            if (this.needsDependencyAnalysis(right)) existingVariable.dependencies = this.findDependencies(assignment.right, left.name);
            if (this.onMatch(existingVariable.node, existingVariable)) return;
          } else if (assignment.left.type === 'MemberExpression') {
            var memberName = memberToString(assignment.left, this.source);
            if (!memberName || this.declaredVariables.has(memberName)) break;
            var metadata = {
              name: memberName,
              node: currentNode,
              dependents: this.dependentsTracker.get(memberName) || new Set(),
              predeclared: false,
              dependencies: this.findDependencies(right, memberName)
            };
            var baseName = memberBaseName(assignment.left, this.source);
            if (baseName && baseName !== memberName && !/^this\./.test(baseName)) { metadata.dependencies.add(baseName.replace('.prototype','')); }
            if (this.dependentsTracker.has(memberName)) this.dependentsTracker.delete(memberName);
            this.declaredVariables.set(memberName, metadata);
            if (this.onMatch(currentNode, metadata)) return;
          }
          break;
        }
        case 'VariableDeclaration': {
          for (var k=0; k<currentNode.declarations.length; k++) {
            var declaration = currentNode.declarations[k];
            if (declaration.id.type !== 'Identifier') continue;
            var metadata2 = {
              name: declaration.id.name,
              node: declaration,
              dependents: this.dependentsTracker.get(declaration.id.name) || new Set(),
              dependencies: new Set(),
              predeclared: false
            };
            var init = declaration.init;
            if (!init && currentNode.kind === 'var') {
              metadata2.predeclared = true;
            } else if (init && this.needsDependencyAnalysis(init)) {
              metadata2.dependencies = this.findDependencies(init, metadata2.name);
            }
            if (this.dependentsTracker.has(metadata2.name)) this.dependentsTracker.delete(metadata2.name);
            this.declaredVariables.set(metadata2.name, metadata2);
            if (this.onMatch(declaration, metadata2)) return;
          }
          break;
        }
      }
    }
  };

  JsAnalyzer.prototype.needsDependencyAnalysis = function(node){
    if (!node) return false;
    switch (node.type) {
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ArrayExpression':
      case 'LogicalExpression':
      case 'CallExpression':
      case 'NewExpression':
      case 'MemberExpression':
      case 'BinaryExpression':
      case 'ConditionalExpression':
      case 'ObjectExpression':
      case 'SequenceExpression':
      case 'Identifier':
        return true;
      default:
        return false;
    }
  };

  JsAnalyzer.prototype.onMatch = function(node, metadata){
    if (!this.hasExtractions) return false;
    var matched = false;
    var result = false;
    for (var i=0; i<this.extractionStates.length; i++) {
      var state = this.extractionStates[i];
      if (!state.node) {
        if (node.type === 'VariableDeclarator' && !node.init) continue;
        result = state.config.match(node);
        if (!result) continue;
        state.node = node;
      } else if (state.node !== node) {
        this.refreshExtractionState(state);
        if (this.shouldStopTraversal()) return true;
        continue;
      }
      matched = true;
      if (metadata) {
        state.metadata = metadata;
        state.dependents = metadata.dependents;
        state.dependencies = metadata.dependencies;
        if (typeof result !== 'boolean') state.matchContext = result;
      }
      this.refreshExtractionState(state);
    }
    if (!matched) return false;
    return this.shouldStopTraversal();
  };

  JsAnalyzer.prototype.refreshExtractionState = function(state){
    if (!state.node) { state.ready = false; return; }
    if (state.config.collectDependencies === false) { state.ready = true; return; }
    if (!state.metadata) { state.ready = false; return; }
    state.ready = this.areDependenciesResolved(state.dependencies);
  };

  JsAnalyzer.prototype.shouldStopTraversal = function(){
    if (!this.hasExtractions) return false;
    var hasStoppingTarget = false;
    for (var i=0; i<this.extractionStates.length; i++) {
      var state = this.extractionStates[i];
      if (state.config.stopWhenReady === false) continue;
      hasStoppingTarget = true;
      if (!state.node) return false;
      if (!state.ready) return false;
    }
    return hasStoppingTarget;
  };

  JsAnalyzer.prototype.areDependenciesResolved = function(dependencies, seen){
    if (!seen) seen = new Set();
    if (!dependencies || dependencies.size === 0) return true;
    var iter = dependencies.values();
    while (true) {
      var step = iter.next(); if (step.done) break; var dependency = step.value;
      if (!dependency) continue;
      if (jsBuiltIns.has(dependency)) continue;
      if (dependency === this.iifeParamName) continue;
      if (seen.has(dependency)) continue;
      var depMeta = this.declaredVariables.get(dependency);
      if (!depMeta) return false;
      seen.add(dependency);
      if (!this.areDependenciesResolved(depMeta.dependencies, seen)) return false;
    }
    return true;
  };

  JsAnalyzer.prototype.findDependencies = function(rootNode, identifierName){
    var dependencies = new Set(); if (!rootNode) return dependencies;
    var scopeStack = [ { names: new Set(), type: 'block' } ];
    var currentScope = function(){ return scopeStack[scopeStack.length - 1]; };
    var isInScope = function(name){ for (var i=scopeStack.length-1; i>=0; i--) { if (scopeStack[i].names.has(name)) return true; } return false; };
    var rootIdentifierName = (rootNode && rootNode.id && rootNode.id.type === 'Identifier') ? rootNode.id.name : undefined;
    var collectBindingIdentifiers = function(pattern, target){
      if (!pattern) return;
      switch (pattern.type) {
        case 'Identifier': target.add(pattern.name); break;
        case 'ObjectPattern':
          for (var i=0; i<pattern.properties.length; i++) {
            var prop = pattern.properties[i];
            if (prop.type === 'RestElement') collectBindingIdentifiers(prop.argument, target);
            else if (prop.type === 'Property') collectBindingIdentifiers(prop.value, target);
          }
          break;
        case 'ArrayPattern':
          for (var j=0; j<pattern.elements.length; j++) { var el = pattern.elements[j]; if (el) collectBindingIdentifiers(el, target); }
          break;
        case 'RestElement': collectBindingIdentifiers(pattern.argument, target); break;
        case 'AssignmentPattern': collectBindingIdentifiers(pattern.left, target); break;
      }
    };
    var collectParams = function(fnNode, target){ if (!fnNode || !fnNode.params) return; for (var i=0; i<fnNode.params.length; i++) collectBindingIdentifiers(fnNode.params[i], target); };
    walkAst(rootNode, {
      enter: (n, parent) => {
        switch (n.type) {
          case 'FunctionDeclaration':
          case 'FunctionExpression':
          case 'ArrowFunctionExpression': {
            var isDecl = n.type === 'FunctionDeclaration';
            var fnName = ('id' in n) ? (n.id && n.id.name) : undefined;
            if (isDecl && fnName) { currentScope().names.add(fnName); }
            var fnScope = { names: new Set(), type: 'function' };
            if (n.type === 'FunctionExpression' && fnName) { fnScope.names.add(fnName); }
            collectParams(n, fnScope.names);
            scopeStack.push(fnScope);
            break;
          }
          case 'BlockStatement': {
            scopeStack.push({ names: new Set(), type: 'block' });
            break;
          }
          case 'CatchClause': {
            var s = new Set(); if (n.param) collectBindingIdentifiers(n.param, s); scopeStack.push({ names: s, type: 'block' });
            break;
          }
          case 'VariableDeclaration': {
            var scope = currentScope();
            for (var i=0; i<n.declarations.length; i++) collectBindingIdentifiers(n.declarations[i].id, scope.names);
            break;
          }
          case 'ClassDeclaration': {
            if (n.id && n.id.name) currentScope().names.add(n.id.name);
            break;
          }
          case 'LabeledStatement': {
            if (n.label && n.label.type === 'Identifier') currentScope().names.add(n.label.name);
            break;
          }
          case 'Identifier': {
            if (n.name === rootIdentifierName) return;
            if (parent && parent.type === 'Property' && parent.key === n && !parent.computed) return;
            if (parent && parent.type === 'MemberExpression' && parent.property === n && !parent.computed) {
              if (parent.object.type === 'ThisExpression') return;
              var full = memberToString(parent, this.source);
              if (!full) return;
              var declaredVariable = this.declaredVariables.get(full);
              if (declaredVariable) {
                declaredVariable.dependents.add(identifierName);
                dependencies.add(full);
              } else if (parent.object.type === 'Identifier') {
                var baseName = parent.object.name;
                var declaredBaseVariable = this.declaredVariables.get(baseName);
                if ((declaredBaseVariable || baseName === this.iifeParamName) && !isInScope(baseName) && !jsBuiltIns.has(baseName)) {
                  if (declaredBaseVariable) declaredBaseVariable.dependents.add(identifierName);
                  dependencies.add(full);
                  var existingTracker = this.dependentsTracker.get(full);
                  if (existingTracker) existingTracker.add(identifierName); else this.dependentsTracker.set(full, new Set([ identifierName ]));
                }
              }
              return;
            }
            if (isInScope(n.name) || jsBuiltIns.has(n.name)) return;
            dependencies.add(n.name);
            var declaredVariable2 = this.declaredVariables.get(n.name);
            if (declaredVariable2) {
              declaredVariable2.dependents.add(identifierName);
            } else {
              var existing = this.dependentsTracker.get(n.name);
              if (existing) existing.add(identifierName); else this.dependentsTracker.set(n.name, new Set([ identifierName ]));
            }
            break;
          }
        }
      },
      leave: (n) => {
        switch (n.type) {
          case 'FunctionDeclaration':
          case 'FunctionExpression':
          case 'ArrowFunctionExpression':
          case 'BlockStatement':
          case 'CatchClause':
            if (scopeStack.length > 1) scopeStack.pop();
            break;
        }
      }
    });
    return dependencies;
  };

  function JsExtractor(analyzer){ if (!(this instanceof JsExtractor)) return new JsExtractor(analyzer); this.analyzer = analyzer; }

  JsExtractor.prototype.areSafeArgs = function(args, mode){
    if (mode === void 0) mode = 'strict';
    return (args || []).every((arg) => { if (!arg) return false; if (arg.type === 'SpreadElement') return false; return this.isSafeInitializer(arg, mode); });
  };

  JsExtractor.prototype.isSafeInitializer = function(node, mode){
    if (mode === void 0) mode = 'strict';
    if (!node) return true;
    switch (node.type) {
      case 'Literal': {
        var literal = node;
        return (typeof literal.value === 'string' || typeof literal.value === 'number' || typeof literal.value === 'boolean' || literal.value === null || Boolean(literal.regex));
      }
      case 'TemplateLiteral': return node.expressions.every((expr) => this.isSafeInitializer(expr, mode));
      case 'ArrayExpression': return node.elements.every((elem) => { if (!elem) return true; if (elem.type === 'SpreadElement') return false; return this.isSafeInitializer(elem, mode); });
      case 'ObjectExpression': {
        return node.properties.every((prop) => {
          if (prop.type !== 'Property') return false;
          if (prop.computed) return false;
          if (prop.kind !== 'init') return false;
          var value = prop.value; if (!value) return false;
          return value.type === 'FunctionExpression' || value.type === 'ArrowFunctionExpression' || value.type === 'Literal';
        });
      }
      case 'CallExpression': {
        if (node.callee.type === 'Identifier' && jsBuiltIns.has(node.callee.name)) {
          return this.areSafeArgs(node.arguments, mode);
        } else if (node.callee.type === 'MemberExpression') {
          if (!this.isSafeInitializer(node.callee.object, mode)) return false;
          if (mode === 'strict') {
            var propertyName = node.callee.property.type === 'Identifier' ? node.callee.property.name : '';
            if (node.callee.computed || !jsBuiltIns.has(propertyName)) return false;
          }
          return this.areSafeArgs(node.arguments, mode);
        }
        return false;
      }
      case 'NewExpression': {
        if (node.callee.type === 'Identifier') {
          if (jsBuiltIns.has(node.callee.name)) return this.areSafeArgs(node.arguments, mode);
          if (mode === 'loose') return this.areSafeArgs(node.arguments, mode);
        }
        return false;
      }
      case 'UnaryExpression': return this.isSafeInitializer(node.argument, mode);
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'Identifier': return true;
      case 'MemberExpression': {
        if (mode === 'loose') {
          if (node.computed && !this.isSafeInitializer(node.property, mode)) return false;
          return this.isSafeInitializer(node.object, mode);
        }
        return false;
      }
      case 'LogicalExpression':
      case 'BinaryExpression': return (this.isSafeInitializer(node.left, mode) && this.isSafeInitializer(node.right, mode));
      case 'ConditionalExpression': {
        if (mode === 'loose') return (this.isSafeInitializer(node.test, mode) && this.isSafeInitializer(node.consequent, mode) && this.isSafeInitializer(node.alternate, mode));
        return false;
      }
      case 'SequenceExpression': return (mode === 'loose') ? node.expressions.every((expr) => this.isSafeInitializer(expr, mode)) : false;
      case 'AssignmentExpression': {
        if (node.left.type === 'MemberExpression' && !node.left.computed) {
          var object = node.left.object;
          if (object.type === 'Identifier' && this.analyzer.declaredVariables.get(object.name)?.node.init !== undefined) {
            return this.isSafeInitializer(node.right, mode);
          }
        } else if (node.left.type === 'Identifier') {
          if (this.analyzer.declaredVariables.has(node.left.name)) return this.isSafeInitializer(node.right, mode);
        }
        return false;
      }
      default: return false;
    }
  };

  JsExtractor.prototype.getInitializerFallback = function(init){
    switch (init && init.type) {
      case 'ObjectExpression':
      case 'NewExpression':
      case 'MemberExpression':
      case 'LogicalExpression': return '{}';
      case 'ArrayExpression': return '[]';
      default: return 'undefined';
    }
  };

  JsExtractor.prototype.renderNode = function(node, preDeclared, options){
    if (options === void 0) options = {};
    var source = this.analyzer.getSource();
    var declaredVariables = this.analyzer.declaredVariables;
    var sideEffectPolicy = options.disallowSideEffectInitializers;
    var sideEffectMode = (typeof sideEffectPolicy === 'object' && sideEffectPolicy !== null) ? (sideEffectPolicy.mode || 'strict') : 'strict';
    var canDisallow = Boolean(sideEffectPolicy);
    var assignmentTarget = node.type === 'AssignmentExpression' ? node : (node.type === 'ExpressionStatement' && node.expression.type === 'AssignmentExpression') ? node.expression : null;
    var init = assignmentTarget && assignmentTarget.operator === '=' ? assignmentTarget.right : (node.type === 'VariableDeclarator' ? node.init : null);
    var forceRemove = canDisallow && init && !this.isSafeInitializer(init, sideEffectMode);
    var initializerFallback = this.getInitializerFallback(init);
    var initSource = initializerFallback;
    if (!forceRemove && init) {
      if (!preDeclared && init.type === 'Identifier' && !declaredVariables.has(init.name)) {
        initSource = initializerFallback;
      } else {
        var left = assignmentTarget && assignmentTarget.left;
        if (left && left.type === 'MemberExpression' && init) {
          if (canDisallow && left.object.type === 'Identifier' && (init.type !== 'FunctionExpression' && init.type !== 'ArrowFunctionExpression' && init.type !== 'LogicalExpression')) {
            return indent + '// Skipped ' + (memberToString(left, source)) + ' assignment.';
          }
        }
        initSource = (extractNodeSource(init, source) || '').trim().replace(/;\s*$/, '') || 'kk';
      }
    }
    if (!forceRemove && init && init.type === 'SequenceExpression' && !/^\(/.test(initSource)) {
      initSource = '(' + initSource + ')';
    }
    var idName = (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') ? node.id.name : (assignmentTarget && assignmentTarget.left.type === 'Identifier') ? assignmentTarget.left.name : (assignmentTarget && assignmentTarget.type === 'AssignmentExpression') ? (memberToString(assignmentTarget.left, source) || 'unknown') : 'unknown';
    var assignmentExpression = idName + ' = ' + initSource + ';';
    if (node.type === 'VariableDeclarator' && node.init && !preDeclared) {
      return indent + 'var ' + assignmentExpression;
    }
    return indent + assignmentExpression;
  };

  JsExtractor.prototype.buildScript = function(config){
    var maxDepth = (config && config.maxDepth != null) ? config.maxDepth : Infinity;
    var forceVarPredeclaration = !!(config && config.forceVarPredeclaration);
    var exportRawValues = !!(config && config.exportRawValues);
    var skipEmitFor = (config && Array.isArray(config.rawValueOnly)) ? config.rawValueOnly : [];

    var extractions = this.analyzer.getExtractedMatches();
    var seen = new Set(extractions.map(function(e){ return (e.metadata && e.metadata.name) || ''; }));

    var snippets = [];
    var predeclaredVarSet = new Set();
    var exported = new Map();
    var exportedRawValues = {};

    function registerPredeclaredVar(name){ if (!name || name.indexOf('.') !== -1) return; predeclaredVarSet.add(name); }

    var visit = (metadata, depth) => {
      depth = depth || 0;
      if (!metadata || depth > maxDepth) return;
      var iter = metadata.dependencies.values();
      while (true) {
        var s = iter.next(); if (s.done) break; var dependency = s.value;
        if (seen.has(dependency)) continue;
        seen.add(dependency);
        var dependencyMetadata = this.analyzer.declaredVariables.get(dependency);
        if (!dependencyMetadata) continue;
        var shouldPredeclare = forceVarPredeclaration || dependencyMetadata.predeclared;
        if (shouldPredeclare) registerPredeclaredVar(dependency);
        if (dependency.indexOf('.') === -1) visit(dependencyMetadata, depth + 1);
        snippets.push(this.renderNode(dependencyMetadata.node, shouldPredeclare, config));
      }
    };

    for (var i=0; i<extractions.length; i++) {
      var extraction = extractions[i];
      var fname = extraction.config.friendlyName;
      var shouldSkip = fname && (skipEmitFor.indexOf(fname) !== -1);
      if (extraction.metadata) {
        if (!shouldSkip) snippets.push(indent + '//#region --- start [' + (fname || 'Unknown') + '] ---');
        var shouldPredeclare = (forceVarPredeclaration || extraction.metadata.predeclared) && !shouldSkip;
        if (shouldPredeclare) registerPredeclaredVar(extraction.metadata.name);
        if (extraction.config.collectDependencies && !shouldSkip) visit.call(this, extraction.metadata);
        if (extraction.matchContext && fname) {
          exported.set(fname, extraction.matchContext);
          if (exportRawValues) {
            var ctx = extraction.matchContext; var src = this.analyzer.getSource(); var rawValue = null;
            if (ctx.type === 'Property') rawValue = extractNodeSource(ctx.value, src);
            else if (ctx.type === 'Identifier') rawValue = ctx.name; else rawValue = extractNodeSource(ctx, src);
            exportedRawValues[fname] = rawValue;
          }
        }
        if (!shouldSkip) {
          snippets.push(this.renderNode(extraction.metadata.node, shouldPredeclare, config));
          snippets.push(indent + '//#endregion --- end [' + (fname || 'Unknown') + '] ---\n');
        }
      }
    }

    var output = [];
    output.push('const window = Object.assign({}, globalThis);');
    output.push('const document = {};');
    output.push('const self = window;\n');
    output.push('const exportedVars = (function(' + (this.analyzer.iifeParamName || '') + ') {');
    if (predeclaredVarSet.size > 0) {
      output.push(indent + 'var ' + Array.from(predeclaredVarSet).join(', ') + ';\n');
    }
    output.push(snippets.join('\n'));
    var exportedVars = [];
    var exportedIter = exported.entries();
    while (true) {
      var step = exportedIter.next(); if (step.done) break;
      var entry = step.value; var friendlyName = entry[0], node = entry[1];
      var currentFunctionNode = null;
      if (node.type === 'Identifier') {
        var decl = this.analyzer.declaredVariables.get(node.name);
        if (decl && decl.node && decl.node.type === 'VariableDeclarator' && decl.node.init && decl.node.init.type === 'FunctionExpression') {
          currentFunctionNode = decl.node;
        }
      } else if (node.type === 'CallExpression') {
        currentFunctionNode = node;
      }
      if (currentFunctionNode) {
        var wrapper = createWrapperFunction(this.analyzer, friendlyName, currentFunctionNode);
        if (wrapper) { output.push(wrapper + '\n'); exportedVars.push(friendlyName); }
      }
    }
    if (exportRawValues) {
      var rawJson = JSON.stringify(exportedRawValues, null, indent.length);
      var rawJsonLines = rawJson.split('\n');
      var formattedRawJson = rawJsonLines[0] + '\n' + rawJsonLines.slice(1).map(function(line){ return indent + line; }).join('\n');
      output.push(indent + 'const rawValues = ' + formattedRawJson + ';\n');
      exportedVars.push('rawValues');
    }
    output.push(indent + 'return { ' + exportedVars.join(', ') + ' };');
    output.push('})({});\n');

    return { output: output.join('\n'), exported: exportedVars, exportedRawValues: exportRawValues ? exportedRawValues : undefined };
  };

  function sigMatcher(node){
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier') {
      var idNode = node.id; var initNode = node.init;
      if (idNode.type === 'Identifier' && initNode && initNode.type === 'FunctionExpression' && initNode.params.length === 3) {
        var functionInitNode = initNode.body; if (!functionInitNode || functionInitNode.type !== 'BlockStatement') return false;
        for (var i=0; i<functionInitNode.body.length; i++) {
          var st = functionInitNode.body[i];
          if (st && st.type === 'ExpressionStatement') {
            var expression = st.expression;
            if (expression.type === 'LogicalExpression' && expression.operator === '&&' && expression.left.type === 'Identifier' && expression.right.type === 'SequenceExpression') {
              var firstExp = expression.right.expressions[0];
              if (firstExp.type === 'AssignmentExpression' && firstExp.operator === '=' && firstExp.left.type === 'Identifier' && firstExp.right.type === 'CallExpression' && firstExp.right.callee.type === 'Identifier') {
                var rightArguments = firstExp.right.arguments;
                if (rightArguments.length >= 1) {
                  var callExpression = rightArguments.find(function(exp){ return exp.type === 'CallExpression'; });
                  if (callExpression && callExpression.type === 'CallExpression' && callExpression.callee.type === 'Identifier' && callExpression.callee.name === 'decodeURIComponent' && callExpression.arguments[0].type === 'Identifier') {
                    return firstExp.right;
                  }
                }
              }
            }
          }
        }
      }
    }
    return false;
  }

  function nMatcher(node){
    if (node.type !== 'VariableDeclarator') return false;
    if (node.id.type === 'Identifier' && node.init && node.init.type === 'ArrayExpression' && node.init.elements[0] && node.init.elements[0].type === 'Identifier') {
      return node.init.elements[0];
    }
    return false;
  }

  function timestampMatcher(node){
    if (node.type !== 'VariableDeclarator' || !(node.init && node.init.type === 'FunctionExpression')) return false;
    var funcBody = node.init.body; if (!funcBody) return false;
    var foundObject = null;
    walkAst(funcBody, function(innerNode){
      if (innerNode.type === 'ObjectExpression') {
        for (var i=0; i<innerNode.properties.length; i++) {
          var prop = innerNode.properties[i];
          if (prop.type === 'Property' && prop.key.type === 'Identifier' && prop.key.name === 'signatureTimestamp') {
            foundObject = prop; return WALK_STOP;
          }
        }
      }
    });
    return foundObject || false;
  }

  g.YT_JS = {
    WALK_STOP: WALK_STOP,
    jsBuiltIns: jsBuiltIns,
    walkAst: walkAst,
    extractNodeSource: extractNodeSource,
    memberToString: memberToString,
    memberBaseName: memberBaseName,
    createWrapperFunction: createWrapperFunction,
    JsAnalyzer: JsAnalyzer,
    JsExtractor: JsExtractor,
    JsMatchers: { sigMatcher: sigMatcher, nMatcher: nMatcher, timestampMatcher: timestampMatcher },
    buildFromSource: function(player_js, emitterOptions){
      var sigFunctionName = 'sigFunction';
      var nFunctionName = 'nFunction';
      var timestampVarName = 'signatureTimestampVar';
      var extractions = [
        { friendlyName: sigFunctionName, match: sigMatcher },
        { friendlyName: nFunctionName, match: nMatcher },
        { friendlyName: timestampVarName, match: timestampMatcher, collectDependencies: false }
      ];
      var jsAnalyzer = new JsAnalyzer(player_js, { extractions: extractions });
      var jsExtractor = new JsExtractor(jsAnalyzer);
      var result = jsExtractor.buildScript(Object.assign({ disallowSideEffectInitializers: true, exportRawValues: true, rawValueOnly: [ 'signatureTimestampVar' ] }, emitterOptions || {}));
      return result;
    }
  };
})();