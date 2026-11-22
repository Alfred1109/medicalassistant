import React from 'react';
import { Link, Outlet } from 'react-router-dom';
import { Button, Container, Box, Paper, Typography, useTheme } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import LanguageSwitch from '../../interface/LanguageSwitch';
import { ArrowBack, FitnessCenter as FitnessCenterIcon } from '@mui/icons-material';

const AuthPage: React.FC = () => {
  const theme = useTheme();
  const { text } = useInterface();

  return (
    <Container component="main" maxWidth="xs" sx={{ py: { xs: 3, sm: 7 } }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
        <Button component={Link} to="/" color="inherit" size="small" startIcon={<ArrowBack />}>
          {text('首页', 'Home')}
        </Button>
        <LanguageSwitch />
      </Box>
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        <Box 
          sx={{ 
            mb: 3, 
            display: 'flex', 
            flexDirection: 'column', 
            alignItems: 'center' 
          }}
        >
          <FitnessCenterIcon 
            sx={{ 
              fontSize: 40, 
              color: 'primary.main',
              mb: 1,
            }} 
          />
          <Typography component="h1" variant="h4" fontWeight="bold">
            RehabAssist
          </Typography>
          <Typography variant="subtitle1" color="text.secondary" gutterBottom>
            {text('医疗康复智能助手', 'Medical Rehabilitation Assistant')}
          </Typography>
        </Box>
        
        <Paper 
          elevation={3} 
          sx={{ 
            p: 4, 
            width: '100%', 
            borderRadius: 2,
            border: `1px solid ${theme.palette.divider}`,
          }}
        >
          <Outlet />
        </Paper>
        
        <Typography variant="body2" color="text.secondary" sx={{ mt: 4 }}>
          © {new Date().getFullYear()} RehabAssist
        </Typography>
      </Box>
    </Container>
  );
};

export default AuthPage; 