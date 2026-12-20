const columnGap = 270;
const nodeWidth = 232;
const nodeHeight = 48;
const rowGap = 72;

function nodeColumn(node) {
  if (node.category === 'direct') return 1;
  if (node.category === 'indirect') return Math.max(2, node.depth);
  return 0;
}

export default function DependencyGraph({ graph }) {
  if (!graph?.nodes?.length) {
    return <p className="muted-message">No internal dependency paths were found for this commit.</p>;
  }

  const columns = new Map();
  const positions = new Map();
  const orderedNodes = [...graph.nodes].sort((first, second) => (
    nodeColumn(first) - nodeColumn(second)
    || first.category.localeCompare(second.category)
    || first.path.localeCompare(second.path)
  ));
  orderedNodes.forEach((node) => {
    const column = nodeColumn(node);
    const row = columns.get(column) ?? 0;
    columns.set(column, row + 1);
    positions.set(node.path, {
      x: 28 + column * columnGap,
      y: 30 + row * rowGap,
    });
  });

  const width = Math.max(760, 56 + Math.max(...columns.keys()) * columnGap + nodeWidth);
  const height = Math.max(110, 30 + Math.max(...columns.values()) * rowGap);
  return (
    <div className="dependency-graph-scroll">
      <svg
        aria-label="Changed modules and reverse dependency paths"
        className="dependency-graph"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
        width={width}
      >
        <defs>
          <marker
            id="dependency-arrow"
            markerHeight="7"
            markerWidth="7"
            orient="auto"
            refX="6"
            refY="3.5"
          >
            <path d="M0,0 L7,3.5 L0,7 z" fill="currentColor" />
          </marker>
        </defs>
        {graph.edges.map((edge) => {
          const from = positions.get(edge.from);
          const to = positions.get(edge.to);
          if (!from || !to) return null;
          return (
            <path
              className="dependency-graph-edge"
              d={`M ${from.x + nodeWidth} ${from.y + nodeHeight / 2} C ${from.x + columnGap / 2} ${from.y + nodeHeight / 2}, ${to.x - columnGap / 2} ${to.y + nodeHeight / 2}, ${to.x} ${to.y + nodeHeight / 2}`}
              key={`${edge.from}:${edge.to}`}
              markerEnd="url(#dependency-arrow)"
            >
              <title>
                {`${edge.from} -> ${edge.to}; imports ${edge.specifier} at line ${edge.line}`}
              </title>
            </path>
          );
        })}
        {orderedNodes.map((node) => {
          const position = positions.get(node.path);
          const shortPath = node.path.split('/').slice(-2).join('/');
          return (
            <g
              className={`dependency-graph-node node-${node.category}`}
              key={node.path}
              transform={`translate(${position.x} ${position.y})`}
            >
              <rect height={nodeHeight} rx="8" width={nodeWidth} />
              <text className="dependency-node-category" x="10" y="16">
                {node.category}
              </text>
              <text className="dependency-node-path" x="10" y="35">
                <title>{node.path}</title>
                {shortPath.length > 32 ? `${shortPath.slice(0, 29)}...` : shortPath}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
