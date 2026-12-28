'use client';

import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { Card, CardBody } from '@/components/ui';

interface GrowthData {
  month: string;
  users: number;
  organizations: number;
  posts?: number;
}

interface GrowthChartProps {
  data: GrowthData[];
  title?: string;
  height?: number;
}

export function GrowthChart({ data, title = 'Growth Metrics', height = 300 }: GrowthChartProps) {
  return (
    <Card>
      <CardBody>
        <h3 className="mb-3 text-base font-semibold text-text">
          {title}
        </h3>
        {data && data.length > 0 ? (
          <ResponsiveContainer width="100%" height={height}>
            <AreaChart data={data}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="month" />
              <YAxis />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'rgba(255, 255, 255, 0.95)',
                  border: '1px solid #ccc',
                  borderRadius: '4px',
                }}
              />
              <Legend />
              <Area
                type="monotone"
                dataKey="users"
                stackId="1"
                stroke="#8884d8"
                fill="#8884d8"
                name="Users"
              />
              <Area
                type="monotone"
                dataKey="organizations"
                stackId="2"
                stroke="#82ca9d"
                fill="#82ca9d"
                name="Organizations"
              />
              {data[0]?.posts !== undefined && (
                <Area
                  type="monotone"
                  dataKey="posts"
                  stackId="3"
                  stroke="#ffc658"
                  fill="#ffc658"
                  name="Posts"
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex items-center justify-center" style={{ height }}>
            <p className="text-sm text-text-muted">
              No growth data available
            </p>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
